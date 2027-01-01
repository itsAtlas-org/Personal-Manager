// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Upcoming grid's stored prefs. Only the parts with a decision in them are worth pinning: the
// day-count clamp, what happens to a "full" (24h) range stored by a build that still offered it,
// this pane's OWN hour windows (kept apart from the Calendar tab's), and the reset that Settings
// still owns now that the controls themselves live on the Focus tab.

import { describe, it, expect, beforeEach } from "vitest";
import {
  FOCUS_ARRANGEMENTS,
  FOCUS_UPCOMING_DAY_CHOICES,
  FOCUS_UPCOMING_RANGES,
  clampFocusUpcomingDays,
  focusViewPrefsAreDefault,
  placeFocusPanel,
  readFocusArrangement,
  readFocusUpcomingBounds,
  readFocusUpcomingDays,
  readFocusUpcomingRange,
  resetFocusViewPrefs,
  stepFocusPanel,
  withModPanels,
  writeFocusArrangement,
  writeFocusLayout,
  writeFocusUpcomingBounds,
  writeFocusUpcomingDays,
} from "./focusPrefs";
import { readRangeBounds, writeRangeBounds } from "./calendarPrefs";

beforeEach(() => {
  localStorage.clear();
});

describe("the Upcoming hour window", () => {
  it("no longer offers 24h in this pane", () => {
    expect(FOCUS_UPCOMING_RANGES).toEqual(["work", "day"]);
  });

  it("lands a stored 24h choice on Day rather than on nothing", () => {
    // Anyone who picked 24h before it was withdrawn would otherwise open a control with no segment
    // selected — and a grid framed by a range the control can't show.
    localStorage.setItem("pm.focus.upcoming.range", "full");
    expect(readFocusUpcomingRange()).toBe("day");
  });

  it("keeps a stored choice that is still offered, and defaults to Day", () => {
    localStorage.setItem("pm.focus.upcoming.range", "work");
    expect(readFocusUpcomingRange()).toBe("work");
    localStorage.clear();
    expect(readFocusUpcomingRange()).toBe("day");
  });
});

describe("the Upcoming day count", () => {
  it("offers exactly the counts the clamp accepts", () => {
    expect(FOCUS_UPCOMING_DAY_CHOICES).toEqual([1, 2, 3, 4]);
    for (const n of FOCUS_UPCOMING_DAY_CHOICES) {
      expect(clampFocusUpcomingDays(n)).toBe(n);
    }
  });

  it("clamps anything outside the window", () => {
    expect(clampFocusUpcomingDays(0)).toBe(1);
    expect(clampFocusUpcomingDays(-4)).toBe(1);
    expect(clampFocusUpcomingDays(9)).toBe(4);
    expect(clampFocusUpcomingDays(2.4)).toBe(2);
  });

  it("round-trips through storage, defaulting to 3", () => {
    expect(readFocusUpcomingDays()).toBe(3);
    writeFocusUpcomingDays(2);
    expect(readFocusUpcomingDays()).toBe(2);
    // An out-of-range value is clamped on the way in, so nothing unreadable can be stored.
    writeFocusUpcomingDays(99);
    expect(readFocusUpcomingDays()).toBe(4);
  });
});

describe("the Upcoming pane's own hour windows", () => {
  it("does not share a store with the Calendar tab, in either direction", () => {
    // This pane is ~26rem tall, so a Work window that suits it is not the one that suits a
    // full-page week grid. Narrowing one must leave the other exactly where it was.
    writeRangeBounds({ work: { startHour: 8.5, endHour: 17.5 } });
    writeFocusUpcomingBounds({ work: { startHour: 10, endHour: 14 } });

    expect(readRangeBounds().work).toEqual({ startHour: 8.5, endHour: 17.5 });
    expect(readFocusUpcomingBounds().work).toEqual({ startHour: 10, endHour: 14 });
  });

  it("validates a stored window, dropping one that is unusable", () => {
    // Same validator as the Calendar tab's — an inverted / sub-1h window is no window at all.
    writeFocusUpcomingBounds({ work: { startHour: 18, endHour: 9 } });
    expect(readFocusUpcomingBounds().work).toBeUndefined();
    // …and unparseable storage reads as "no custom window", never as a throw.
    localStorage.setItem("pm.focus.upcoming.bounds", "{not json");
    expect(readFocusUpcomingBounds()).toEqual({});
  });
});

describe("the Focus view prefs as a whole (Settings' Reset Focus)", () => {
  it("reports default until something moves, and reset puts every part back", () => {
    expect(focusViewPrefsAreDefault()).toBe(true);

    // Each of the four keys on its own is enough to make the tab non-default, so the Reset link
    // appears for any of them — not just the one Settings used to show a control for.
    writeFocusLayout("vertical");
    expect(focusViewPrefsAreDefault()).toBe(false);
    resetFocusViewPrefs();
    expect(focusViewPrefsAreDefault()).toBe(true);

    writeFocusUpcomingDays(1);
    expect(focusViewPrefsAreDefault()).toBe(false);
    resetFocusViewPrefs();
    expect(focusViewPrefsAreDefault()).toBe(true);

    writeFocusUpcomingBounds({ day: { startHour: 6, endHour: 22 } });
    expect(focusViewPrefsAreDefault()).toBe(false);
    resetFocusViewPrefs();
    expect(focusViewPrefsAreDefault()).toBe(true);
    expect(readFocusUpcomingBounds()).toEqual({});
  });
});

describe("where the Focus panels sit", () => {
  const day = FOCUS_ARRANGEMENTS.day;
  const all = () => true;

  it("reads back what was kept, and drops what it doesn't know or has twice", () => {
    localStorage.setItem(
      "pm.focus.arrangement",
      JSON.stringify({ left: ["projects", "gone", "projects"], right: ["projects", "today"] }),
    );
    // Panels the stored one never heard of go to the end of their usual column, but for the lead.
    expect(readFocusArrangement("day")).toEqual({
      left: ["lead", "projects", "briefing", "meetings"],
      right: ["today", "upcoming"],
    });
    localStorage.setItem("pm.focus.arrangement", "{nonsense");
    expect(readFocusArrangement("day")).toBeNull();
  });

  it("has no place for the Focus box, which stands with the briefing", () => {
    const old = { left: ["lead", "actions", "today"], right: ["upcoming", "briefing", "projects"] };
    localStorage.setItem("pm.focus.arrangement", JSON.stringify(old));
    expect(readFocusArrangement("day")).toEqual({
      left: ["lead", "today", "meetings"],
      right: ["upcoming", "briefing", "projects"],
    });
  });

  it("counts as changed, and Reset Focus puts it back", () => {
    writeFocusArrangement("table", placeFocusPanel(day, "today", "right", null));
    expect(focusViewPrefsAreDefault()).toBe(false);
    resetFocusViewPrefs();
    expect(readFocusArrangement("table")).toBeNull();
    expect(focusViewPrefsAreDefault()).toBe(true);
  });

  it("knows a drop where the panel already is", () => {
    expect(placeFocusPanel(day, "briefing", "left", "today")).toBe(day);
    expect(placeFocusPanel(day, "projects", "right", null)).toBe(day);
  });

  it("steps past a panel that isn't on the page", () => {
    const next = stepFocusPanel(day, "meetings", "up", (id) => id !== "today", false);
    expect(next?.left).toEqual(["lead", "meetings", "briefing", "today"]);
    expect(stepFocusPanel(day, "lead", "up", all, false)).toBeNull();
  });

  it("gives a mod's panel a place, and keeps the one it was given", () => {
    const news = "mod:atlas.news";
    expect(withModPanels("day", day, [news]).left.slice(-1)).toEqual([news]);
    expect(withModPanels("table", FOCUS_ARRANGEMENTS.table, [news]).right.slice(-1)).toEqual([
      news,
    ]);
    expect(withModPanels("day", day, [])).toBe(day);
    // Kept while its mod is away; an id no mod can have is not.
    localStorage.setItem(
      "pm.focus.arrangement",
      JSON.stringify({ left: [news, "mod:Nope", "mod:"], right: ["projects", news] }),
    );
    const kept = readFocusArrangement("day")!;
    expect(kept.left).toEqual(["lead", news, "briefing", "today", "meetings"]);
    expect(kept.right).toEqual(["projects", "upcoming"]);
    expect(withModPanels("day", kept, [news])).toBe(kept);
  });

  it("runs through both columns when they are stacked", () => {
    const down = stepFocusPanel(day, "meetings", "down", all, true);
    expect(down).toEqual({
      left: ["lead", "briefing", "today"],
      right: ["upcoming", "meetings", "projects"],
    });
    expect(stepFocusPanel(day, "meetings", "right", all, true)).toBeNull();
  });
});
