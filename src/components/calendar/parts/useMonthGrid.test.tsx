// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect } from "vitest";
import {
  buildWeekRows,
  chipsShown,
  dayList,
  MONTH_MAX_BAND_LANES,
  weekRowBuilder,
  weekStartMonday,
} from "./useMonthGrid";
import { dayKey, DRAFT_EVENT_ID } from "../../../lib/calendar-layout";

describe("weekStartMonday", () => {
  it("returns the Monday of the week the date falls in", () => {
    // 2026-07-15 is a Wednesday → Monday is 2026-07-13.
    const mon = weekStartMonday(new Date(2026, 6, 15));
    expect(mon.getDay()).toBe(1);
    expect(dayKey(mon)).toBe(dayKey(new Date(2026, 6, 13)));
  });

  it("is idempotent on a Monday", () => {
    const mon = new Date(2026, 6, 13);
    expect(dayKey(weekStartMonday(mon))).toBe(dayKey(mon));
  });
});

describe("buildWeekRows (continuous stream)", () => {
  const start = weekStartMonday(new Date(2026, 6, 13)); // a Monday

  it("produces the requested number of Monday-first week rows of 7 consecutive days", () => {
    const weeks = buildWeekRows(start, 10, []);
    expect(weeks).toHaveLength(10);
    for (const w of weeks) {
      expect(w.cells).toHaveLength(7);
      expect(w.cells[0].date.getDay()).toBe(1); // Monday first
      for (let i = 1; i < 7; i++) {
        expect(w.cells[i].date.getTime() - w.cells[i - 1].date.getTime()).toBe(86_400_000);
      }
    }
    // Weeks are consecutive across the stream.
    expect(weeks[1].cells[0].date.getTime() - weeks[0].cells[0].date.getTime()).toBe(
      7 * 86_400_000,
    );
  });

  it("gives the same row again when it is asked again, so a week already drawn can be left alone", () => {
    const rowAt = weekRowBuilder(start, 10, []);
    expect(rowAt(4)).toBe(rowAt(4));
    expect(rowAt(4)).toEqual(buildWeekRows(start, 10, [])[4]);
  });

  it("marks every day in-month when no focus month is given (the stream case)", () => {
    const weeks = buildWeekRows(start, 6, []);
    expect(weeks.every((w) => w.cells.every((c) => c.inMonth))).toBe(true);
  });

  it("marks only the focus month's days in-month (the single-grid case)", () => {
    const weeks = buildWeekRows(start, 6, [], { year: 2026, month: 6 }); // July
    for (const w of weeks) {
      for (const c of w.cells) {
        const isJuly = c.date.getFullYear() === 2026 && c.date.getMonth() === 6;
        expect(c.inMonth).toBe(isJuly);
      }
    }
  });

  // A timed event across midnight is still one bar here (Month keeps bars; only Day/Week fill the
  // hours). A bar cut off by the grid's own edge must say it continues, or it reads as the event's
  // start (and Month prints a timed bar's start time there).
  const timed = (startIso: string, endIso: string) => ({
    id: "e",
    calendar_id: "c",
    summary: "Night shift",
    description: null,
    location: null,
    start: startIso,
    end: endIso,
    all_day: false,
    html_link: null,
    uid: null,
  });

  it("keeps a timed event across midnight as a bar, continuing past the grid's edges", () => {
    // November 2026's grid starts on Mon 26-10; the event began the night before.
    const gridStart = new Date(2026, 9, 26);
    const before = buildWeekRows(gridStart, 6, [
      timed("2026-10-25T22:00:00", "2026-10-26T02:00:00"),
    ]);
    expect(before[0].bands).toHaveLength(1);
    expect(before[0].bands[0].continuesLeft).toBe(true);
    // And one that runs past the grid's last day (Sun 6-12).
    const after = buildWeekRows(gridStart, 6, [
      timed("2026-12-06T22:00:00", "2026-12-07T02:00:00"),
    ]);
    expect(after[5].bands[0].continuesRight).toBe(true);
    // Inside the grid, the ends are its own.
    const inside = buildWeekRows(gridStart, 6, [
      timed("2026-11-03T22:00:00", "2026-11-04T02:00:00"),
    ]);
    const bar = inside.flatMap((w) => w.bands)[0];
    expect([bar.continuesLeft, bar.continuesRight]).toEqual([false, false]);
  });

  it("lists a day's mod entries after everything of the person's own, timed events included", () => {
    const day = { ...timed("2026-07-15", ""), end: null, all_day: true };
    const weeks = buildWeekRows(start, 1, [
      { ...day, id: "mod", calendar_id: "mod:acme.habits" },
      { ...day, id: "more", calendar_id: "pm:mods-more" },
      { ...timed("2026-07-15T18:00:00", "2026-07-15T19:00:00"), id: "dinner" },
      { ...day, id: "pinboard", calendar_id: "pm:pinboard" },
      { ...day, id: "holiday" },
    ]);
    expect(weeks[0].cells[2].chips.map((e) => e.id)).toEqual([
      "pinboard",
      "holiday",
      "dinner",
      "mod",
      "more",
    ]);
  });

  // The new event's ghost (#884, C10c) is never folded into "+N more" as it's typed: past the lane
  // cap it would only add to the count. It takes the top lane instead.
  it("gives the new event's ghost band the top lane, under three bands already there", () => {
    const span = (id: string, start: string, end: string) => ({
      ...timed(start, end),
      id,
      all_day: true,
    });
    const weeks = buildWeekRows(start, 1, [
      span("a", "2026-07-13", "2026-07-18"),
      span("b", "2026-07-13", "2026-07-18"),
      span("c", "2026-07-13", "2026-07-18"),
      span(DRAFT_EVENT_ID, "2026-07-15", "2026-07-17"),
    ]);
    const lanes = new Map(weeks[0].bands.map((b) => [b.ev.id, b.lane]));
    expect(lanes.get(DRAFT_EVENT_ID)).toBe(0);
    expect(weeks[0].bands).toHaveLength(MONTH_MAX_BAND_LANES);
    // The band it put out of sight is counted instead.
    expect(weeks[0].cells[0].hiddenBands).toBe(1);
  });

  // The stream runs for months: the ghost's top lane is its own weeks', so a week it never touches
  // keeps its bands where they were, none folded away and no row added.
  it("leaves a week the ghost band doesn't touch as it was", () => {
    const span = (id: string, start: string, end: string) => ({
      ...timed(start, end),
      id,
      all_day: true,
    });
    const before = [
      span("a", "2026-07-13", "2026-07-18"),
      span("b", "2026-07-13", "2026-07-18"),
      span("c", "2026-07-13", "2026-07-18"),
    ];
    const plain = buildWeekRows(start, 3, before);
    // Two weeks on, timed across midnight: a band, as a start moved to 23:30 makes it.
    const weeks = buildWeekRows(start, 3, [
      ...before,
      { ...timed("2026-07-28T23:30:00", "2026-07-29T00:30:00"), id: DRAFT_EVENT_ID },
    ]);
    const lanes = new Map(weeks[0].bands.map((b) => [b.ev.id, b.lane]));
    expect([lanes.get("a"), lanes.get("b"), lanes.get("c")]).toEqual([0, 1, 2]);
    expect(weeks[0].cells.map((c) => c.hiddenBands)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(weeks[0].laneCount).toBe(plain[0].laneCount);
    // And the ghost has the top lane in its own week.
    expect(weeks[2].bands.map((b) => [b.ev.id, b.lane])).toEqual([[DRAFT_EVENT_ID, 0]]);
  });

  // The same for bands that run into the ghost's days: kept out of the top lane for their whole run,
  // they'd leave it empty and fold one away in every week they cover. They give it up only in the
  // ghost's own week.
  it("leaves the weeks the ghost band doesn't touch as they were, for bands that reach its days", () => {
    const span = (id: string, start: string, end: string) => ({
      ...timed(start, end),
      id,
      all_day: true,
    });
    // From two weeks before the ghost's week to the week after it.
    const through = [
      span("a", "2026-07-13", "2026-08-06"),
      span("b", "2026-07-13", "2026-08-06"),
      span("c", "2026-07-13", "2026-08-06"),
    ];
    const plain = buildWeekRows(start, 4, through);
    const weeks = buildWeekRows(start, 4, [
      ...through,
      { ...timed("2026-07-28T23:30:00", "2026-07-29T00:30:00"), id: DRAFT_EVENT_ID },
    ]);
    for (const w of [0, 1, 3]) {
      const lanes = new Map(weeks[w].bands.map((b) => [b.ev.id, b.lane]));
      expect([lanes.get("a"), lanes.get("b"), lanes.get("c")]).toEqual([0, 1, 2]);
      expect(weeks[w].cells.map((c) => c.hiddenBands)).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect(weeks[w].laneCount).toBe(plain[w].laneCount);
    }
    // In its own week the ghost has the top lane, and the band it puts out of sight is counted.
    expect(weeks[2].bands.find((b) => b.ev.id === DRAFT_EVENT_ID)?.lane).toBe(0);
    expect(weeks[2].cells[0].hiddenBands).toBe(1);
  });
});

// The stream draws a slice of ten years of weeks: the slice is the full build's rows, with the lanes
// packed over the whole range, so a band keeps its lane however much of the range is drawn.
describe("buildWeekRows: only a slice", () => {
  const start = weekStartMonday(new Date(2026, 6, 13));
  const ev = (id: string, startIso: string, endIso: string, allDay = true) => ({
    id,
    calendar_id: "c",
    summary: id,
    description: null,
    location: null,
    start: startIso,
    end: endIso,
    all_day: allDay,
    html_link: null,
    uid: null,
  });
  const events = [
    // Starts a week before the slice and runs two into it, over another band that begins inside.
    ev("long", "2026-07-20", "2026-08-12"),
    ev("short", "2026-08-03", "2026-08-05"),
    ev("lunch", "2026-08-04T12:00:00", "2026-08-04T13:00:00", false),
    ev("far", "2027-03-01", "2027-03-04"),
    ev(DRAFT_EVENT_ID, "2026-08-04", "2026-08-06"),
  ];

  it("equals the full build's rows from..to, cells and band lanes alike", () => {
    const full = buildWeekRows(start, 40, events);
    const slice = buildWeekRows(start, 40, events, undefined, { from: 3, to: 9 });
    expect(slice).toHaveLength(6);
    expect(slice).toEqual(full.slice(3, 9));
  });

  it("keeps the lanes of a band that starts before the slice", () => {
    // "long" begins in row 1; the slice from row 3 still has it in its lane, under what's packed with it.
    const full = buildWeekRows(start, 40, events);
    const slice = buildWeekRows(start, 40, events, undefined, { from: 3, to: 5 });
    const inSlice = slice[0].bands.find((b) => b.ev.id === "long");
    expect(inSlice).toBeDefined();
    expect(inSlice?.continuesLeft).toBe(true);
    expect(inSlice?.lane).toBe(full[3].bands.find((b) => b.ev.id === "long")?.lane);
  });

  it("clamps the slice to the rows there are, and a bare build is the whole range", () => {
    const full = buildWeekRows(start, 12, events);
    expect(buildWeekRows(start, 12, events, undefined, { from: -4, to: 99 })).toEqual(full);
    expect(buildWeekRows(start, 12, events, undefined, { from: 5, to: 5 })).toEqual([]);
    expect(buildWeekRows(start, 12, events, undefined, { from: 10, to: 99 })).toEqual(
      full.slice(10),
    );
  });
});

describe("chipsShown", () => {
  const chip = (id: string) => ({
    id,
    calendar_id: "c",
    summary: id,
    description: null,
    location: null,
    start: "2026-07-15T09:00:00",
    end: "2026-07-15T10:00:00",
    all_day: false,
    html_link: null,
    uid: null,
  });
  const ids = (evs: { id: string }[]) => evs.map((e) => e.id);

  it("draws the first that fit, and the ghost in the last place when it would fold away", () => {
    const day = [chip("a"), chip("b"), chip("c"), chip("d"), chip(DRAFT_EVENT_ID)];
    expect(ids(chipsShown(day, 3))).toEqual(["a", "b", DRAFT_EVENT_ID]);
    // Already in reach, it stays where it sorts.
    expect(ids(chipsShown([chip(DRAFT_EVENT_ID), ...day.slice(0, 3)], 3))).toEqual([
      DRAFT_EVENT_ID,
      "a",
      "b",
    ]);
    // Without a ghost, the first that fit.
    expect(ids(chipsShown(day.slice(0, 4), 3))).toEqual(["a", "b", "c"]);
    expect(chipsShown(day, 0)).toEqual([]);
  });
});

// What "+N more" lists. Times are local (no Z), so the days hold in any zone.
describe("dayList", () => {
  const ev = (id: string, start: string, end: string | null = null) => ({
    id,
    calendar_id: "home",
    summary: id,
    description: null,
    location: null,
    start,
    end,
    all_day: start.length === 10,
    html_link: null,
    uid: null,
  });
  const ids = (list: { id: string }[]) => list.map((e) => e.id);
  const day = new Date(2026, 9, 13);

  it("lists what runs over days first, then all-day, then timed by start", () => {
    const events = [
      ev("late", "2026-10-13T15:00:00", "2026-10-13T16:00:00"),
      ev("short-run", "2026-10-12", "2026-10-14"),
      ev("all-day", "2026-10-13", "2026-10-14"),
      ev("overnight", "2026-10-13T23:00:00", "2026-10-14T01:00:00"),
      ev("long-run", "2026-10-12", "2026-10-20"),
      ev("early", "2026-10-13T08:00:00", "2026-10-13T09:00:00"),
      ev("from-last-night", "2026-10-12T23:00:00", "2026-10-13T01:00:00"),
    ];
    expect(ids(dayList(events, day))).toEqual([
      "long-run",
      "short-run",
      "from-last-night",
      "overnight",
      "all-day",
      "early",
      "late",
    ]);
  });

  it("leaves out other days, an all-day end being the day after and a midnight end too", () => {
    const events = [
      ev("yesterday", "2026-10-12", "2026-10-13"),
      ev("until-midnight", "2026-10-12T22:00:00", "2026-10-13T00:00:00"),
      ev("tomorrow", "2026-10-14T08:00:00"),
    ];
    expect(dayList(events, day)).toEqual([]);
  });

  it("puts the new event's ghost on top of the runs, and mods' dates after the day's own", () => {
    const events = [
      { ...ev("mod", "2026-10-13"), calendar_id: "mod:acme.bins" },
      ev("own", "2026-10-13T08:00:00"),
      ev("run", "2026-10-11", "2026-10-16"),
      ev(DRAFT_EVENT_ID, "2026-10-13", "2026-10-15"),
    ];
    expect(ids(dayList(events, day))).toEqual([DRAFT_EVENT_ID, "run", "own", "mod"]);
  });
});

describe("buildWeekRows: fewer lanes", () => {
  const band = (id: string) => ({
    id,
    calendar_id: "c",
    summary: id,
    description: null,
    location: null,
    start: "2026-07-14",
    end: "2026-07-17",
    all_day: true,
    html_link: null,
    uid: null,
  });

  it("counts the bands past them on every day they cover, and the day's list keeps them", () => {
    const events = [band("a"), band("b"), band("c")];
    const [week] = buildWeekRows(new Date(2026, 6, 13), 1, events, undefined, undefined, 1);
    expect(week.laneCount).toBe(1);
    expect(week.bands.map((b) => b.ev.id)).toEqual(["a"]);
    expect(week.cells.map((c) => c.hiddenBands)).toEqual([0, 2, 2, 2, 0, 0, 0]);
    expect(dayList(events, new Date(2026, 6, 15)).map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("gives a band a lane that is free in the week, and counts it only where there is none", () => {
    const events = [
      { ...band("Conference"), start: "2026-10-12", end: "2026-10-14" },
      { ...band("Holiday"), start: "2026-10-13", end: "2026-10-31" },
    ];
    const weeks = buildWeekRows(new Date(2026, 9, 12), 3, events, undefined, undefined, 1);
    expect(weeks.map((w) => w.bands.map((b) => [b.ev.id, b.lane]))).toEqual([
      [["Conference", 0]],
      [["Holiday", 0]],
      [["Holiday", 0]],
    ]);
    expect(weeks[0].cells.map((c) => c.hiddenBands)).toEqual([0, 1, 1, 1, 1, 1, 1]);
    expect(weeks[1].cells.map((c) => c.hiddenBands)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(weeks.map((w) => w.laneCount)).toEqual([1, 1, 1]);
  });
});
