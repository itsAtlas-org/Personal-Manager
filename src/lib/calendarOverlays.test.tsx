// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Calendar draws for mods (#1274): the entries as events, where a click goes, and the read
// both homes of the calendar list share.

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarOverlay } from "./types";

const ipc = vi.hoisted(() => ({
  calendarOverlays: vi.fn(),
  onCalendarOverlaysChanged: vi.fn(),
  onCalendarSynced: vi.fn(async () => () => {}),
}));
vi.mock("./ipc", async (importOriginal) => ({ ...(await importOriginal<object>()), ...ipc }));

import { isOtherModEvent, isOverlayEvent } from "../kit/lib/calendar-layout";
import {
  modOverlayEvents,
  otherMods,
  overlaySource,
  overlayTab,
  useCalendarOverlays,
} from "./calendarOverlays";

const group = (source: string, over: Partial<CalendarOverlay> = {}): CalendarOverlay => ({
  source,
  label: "Habits",
  tab: "Habits",
  entries: [{ id: "h1", date: "2026-12-02", label: "Run" }],
  ...over,
});
const pinboard = group("pm:pinboard", { label: "Pinboard", tab: "Pinboard" });
const habits = group("mod:acme.habits");
const bins = group("mod:acme.bins", { label: "Bin days", tab: null });
const none = new Set<string>();

describe("the entries as events", () => {
  it("are all-day events of their mod's own source, told apart when two mods use one id", () => {
    const events = modOverlayEvents([pinboard, habits, bins], true, none);
    expect(events.map((e) => [e.id, e.calendar_id, e.inert])).toEqual([
      ["pinboard:h1", "pm:pinboard", false],
      ["mod:acme.habits:h1", "mod:acme.habits", false],
      ["mod:acme.bins:h1", "mod:acme.bins", true],
    ]);
    // Any mod's but the Pinboard's say whose they are.
    expect(events.map((e) => e.summary)).toEqual(["Run", "Run · Habits", "Run · Bin days"]);
    for (const e of events) {
      expect(e).toMatchObject({ start: "2026-12-02", all_day: true, uid: null });
      // Never dragged, never counted as a synced event.
      expect(isOverlayEvent(e)).toBe(true);
    }
  });

  it("are left out where a calendar that is drawn shows the same day (#1405)", () => {
    const synced = group("mod:atlas.finances", {
      label: "Finances",
      entries: [
        { id: "a1:2026-12-02", date: "2026-12-02", label: "Example: 9.99", twin: "gcal:me:bills" },
        { id: "b2:2026-12-02", date: "2026-12-02", label: "Other: 5.00" },
      ],
    });
    const drawn = (hidden: string[]) =>
      modOverlayEvents([synced], true, new Set(hidden)).map((e) => e.summary);
    expect(drawn([])).toEqual(["Other: 5.00 · Finances"]);
    expect(drawn(["gcal:me:bills"])).toHaveLength(2);
  });

  it("go nowhere on a Calendar that can't open a tab", () => {
    expect(modOverlayEvents([pinboard, habits], false, none).every((e) => e.inert)).toBe(true);
  });

  it("open their mod's tab, the Pinboard's by its mod id", () => {
    const [p, h, b] = modOverlayEvents([pinboard, habits, bins], true, none);
    const all = [pinboard, habits, bins];
    expect(overlayTab(all, p)?.view).toBe("mod:atlas.pinboard");
    expect(overlayTab(all, h)?.view).toBe("mod:acme.habits");
    expect(overlayTab(all, b)).toBeNull();
    expect(overlayTab([], h)).toBeNull();
    expect(overlayTab(all, { ...h, calendar_id: "gcal:work" })).toBeNull();
  });

  it("are named as the backend names them", () => {
    expect(overlaySource("acme.habits")).toBe("mod:acme.habits");
    expect(overlaySource("atlas.pinboard")).toBe("pm:pinboard");
    expect(otherMods([pinboard, habits])).toEqual([habits]);
  });
});

describe("a day's places for the mods beside the Pinboard", () => {
  // A mod named by its letter, with `n` entries on `day`: a1, a2, …
  const mod = (id: string, n: number, day = "2026-12-02") =>
    group(`mod:acme.${id}`, {
      label: id.toUpperCase(),
      entries: Array.from({ length: n }, (_, i) => ({
        id: `${id}${i + 1}`,
        date: day,
        label: `${id}${i + 1}`,
      })),
    });
  const drawn = (overlays: CalendarOverlay[], hidden = none) =>
    modOverlayEvents(overlays, true, hidden).map((e) => e.summary);

  it("are five, dealt in turn: many mods get one each, and the rest are one entry", () => {
    const mods = ["a", "b", "c", "d", "e", "f", "g"].map((id) => mod(id, 2));
    const events = modOverlayEvents(mods, true, none);
    expect(events.map((e) => e.summary)).toEqual([
      "a1 · A",
      "b1 · B",
      "c1 · C",
      "d1 · D",
      "e1 · E",
      "9 more from mods: A (1), B (1), C (1), D (1), E (1), F (2), G (2)",
    ]);
    const more = events[5];
    // Drawn as a mod's, and neither any mod's colour nor a tab to open.
    expect(more).toMatchObject({ start: "2026-12-02", all_day: true, inert: true, uid: null });
    expect(isOtherModEvent(more)).toBe(true);
    expect(mods.map((m) => m.source)).not.toContain(more.calendar_id);
    expect(overlayTab(mods, more)).toBeNull();
  });

  it("don't all go to a greedy mod while another waits, and do when none does", () => {
    expect(drawn([mod("a", 2000), mod("b", 4)])).toEqual([
      "a1 · A",
      "a2 · A",
      "a3 · A",
      "b1 · B",
      "b2 · B",
      "1999 more from mods: A (1997), B (2)",
    ]);
    // Whichever comes first.
    expect(drawn([mod("a", 1), mod("b", 40)])).toEqual([
      "a1 · A",
      "b1 · B",
      "b2 · B",
      "b3 · B",
      "b4 · B",
      "36 more from mods: B (36)",
    ]);
    expect(drawn([mod("a", 5)])).toHaveLength(5);
  });

  it("aren't taken by a hidden mod, which isn't counted in what is left either", () => {
    const hidden = new Set(["mod:acme.a"]);
    expect(drawn([mod("a", 40), mod("b", 5)], hidden)).toEqual(
      [1, 2, 3, 4, 5].map((i) => `b${i} · B`),
    );
    expect(drawn([mod("a", 40), pinboard], new Set([...hidden, "pm:pinboard"]))).toEqual([]);
  });

  it("are each day's own, and the Pinboard's entries take none", () => {
    const board = group("pm:pinboard", { entries: mod("p", 9).entries });
    const two = group("mod:acme.a", {
      label: "A",
      entries: [...mod("x", 6).entries, ...mod("y", 5, "2026-12-03").entries],
    });
    const events = modOverlayEvents([board, two], true, none);
    const on = (day: string, source: string) =>
      events.filter((e) => e.start === day && e.calendar_id === source).length;
    expect(on("2026-12-02", "pm:pinboard")).toBe(9);
    expect(on("2026-12-02", "mod:acme.a")).toBe(5);
    expect(on("2026-12-03", "mod:acme.a")).toBe(5);
    expect(events.filter((e) => /more from mods/.test(e.summary)).map((e) => e.start)).toEqual([
      "2026-12-02",
    ]);
  });
});

describe("useCalendarOverlays", () => {
  let changed: () => void;
  const stop = vi.fn();
  beforeEach(() => {
    ipc.calendarOverlays.mockReset().mockResolvedValue([habits]);
    ipc.onCalendarOverlaysChanged.mockReset().mockImplementation((cb: () => void) => {
      changed = cb;
      return Promise.resolve(stop);
    });
    stop.mockClear();
  });
  afterEach(cleanup);
  const settle = () => act(async () => {});

  it("cleans the mods' own words as their tabs' are cleaned", async () => {
    ipc.calendarOverlays.mockResolvedValue([
      group("mod:acme.a", { label: "Due\u202e  dates", tab: "x".repeat(60) }),
      group("mod:acme.b", { label: "\u200b", tab: "\u200b" }),
    ]);
    const { result } = renderHook(() => useCalendarOverlays());
    await settle();
    expect(result.current.map((o) => o.label)).toEqual(["Due dates", "Mod"]);
    expect(Array.from(result.current[0].tab!)).toHaveLength(40);
    expect(result.current[1].tab).toBe("Mod");
  });

  it("reads on mount, on focus and when PM says so, and keeps the last good answer", async () => {
    const { result, unmount } = renderHook(() => useCalendarOverlays());
    await settle();
    expect(result.current).toEqual([habits]);
    ipc.calendarOverlays.mockResolvedValue([habits, bins]);
    await act(async () => changed());
    expect(result.current).toHaveLength(2);
    ipc.calendarOverlays.mockResolvedValue([bins]);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(result.current).toEqual([bins]);
    ipc.calendarOverlays.mockRejectedValue(new Error("locked"));
    await act(async () => changed());
    expect(result.current).toEqual([bins]);
    unmount();
    expect(stop).toHaveBeenCalledOnce();
    const asked = ipc.calendarOverlays.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    expect(ipc.calendarOverlays).toHaveBeenCalledTimes(asked);
  });

  it("ends on the newest answer, so a pause can't be undone by a slower read", async () => {
    let slow: (o: CalendarOverlay[]) => void = () => {};
    const { result } = renderHook(() => useCalendarOverlays());
    await settle();
    ipc.calendarOverlays.mockReturnValueOnce(new Promise((r) => (slow = r)));
    await act(async () => changed());
    ipc.calendarOverlays.mockResolvedValue([]);
    await act(async () => changed());
    await act(async () => slow([habits]));
    expect(result.current).toEqual([]);
  });

  it("has one read on its way and one waiting, and draws each answer while a mod keeps publishing", async () => {
    const answers: ((o: CalendarOverlay[]) => void)[] = [];
    ipc.calendarOverlays.mockImplementation(() => new Promise((r) => answers.push(r)));
    const { result } = renderHook(() => useCalendarOverlays());
    await settle();
    for (let round = 0; round < 3; round++) {
      // Ten more sets before each answer: they are one read, asked once this one is back.
      for (let i = 0; i < 10; i++) await act(async () => changed());
      expect(answers).toHaveLength(round + 1);
      const now = group("mod:acme.habits", { label: `Round ${round}` });
      await act(async () => answers[round]([now]));
      expect(result.current).toEqual([now]);
      expect(answers).toHaveLength(round + 2);
    }
    // It stops: the read that was waiting is the last, and its answer is what stays.
    await act(async () => answers[3]([bins]));
    expect(result.current).toEqual([bins]);
    expect(answers).toHaveLength(4);
    // A read that fails doesn't keep the next one from being asked.
    ipc.calendarOverlays.mockRejectedValueOnce(new Error("locked"));
    await act(async () => changed());
    ipc.calendarOverlays.mockResolvedValue([habits]);
    await act(async () => changed());
    expect(result.current).toEqual([habits]);
  });

  it("asks nothing while the sidebar isn't showing the list", async () => {
    renderHook(() => useCalendarOverlays(false));
    await settle();
    expect(ipc.calendarOverlays).not.toHaveBeenCalled();
    expect(ipc.onCalendarOverlaysChanged).not.toHaveBeenCalled();
  });
});
