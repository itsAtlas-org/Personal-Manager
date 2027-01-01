// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import { dayInWords, formatClock, formatHM, formatNumber, writeDates, writeTimes } from "./format";
import {
  AMERICAN,
  BRITISH,
  knownLocale,
  onRegionLocale,
  perRegion,
  regionLocale,
  setRegionLocale,
} from "./region";

afterEach(() => setRegionLocale(null));

// Which space stands before AM and PM is the engine's choice.
const plain = (text: string) => text.replace(/\s/g, " ");
const at = new Date(2026, 11, 31, 15, 30);

describe("the region in use", () => {
  it("is the web engine's own until a page has been told one", () => {
    expect(regionLocale()).toBeUndefined();
    setRegionLocale("no such tag");
    expect(regionLocale()).toBeUndefined();
  });

  it("tells who asked to hear of it, once for each change", () => {
    const heard = vi.fn();
    const stop = onRegionLocale(heard);
    setRegionLocale(BRITISH);
    setRegionLocale(BRITISH);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    setRegionLocale(AMERICAN);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("makes a format once for each region", () => {
    const make = vi.fn((locale: string | undefined) => locale);
    const format = perRegion(make);
    setRegionLocale(BRITISH);
    expect([format(), format()]).toEqual([BRITISH, BRITISH]);
    setRegionLocale(AMERICAN);
    expect(format()).toBe(AMERICAN);
    expect(make).toHaveBeenCalledTimes(2);
  });

  it("knows a tag from a word", () => {
    expect(knownLocale("de-DE")).toBe("de-DE");
    for (const tag of ["", "not a tag", null, undefined, 3]) expect(knownLocale(tag)).toBeNull();
  });
});

describe("what is written in each region", () => {
  it("is the clock, the days and the numbers", () => {
    setRegionLocale(BRITISH);
    expect(formatClock(at)).toBe("15:30");
    expect(dayInWords(at)).toBe("Thursday 31 December");
    expect(formatNumber(1234.5)).toBe("1,234.5");
    setRegionLocale(AMERICAN);
    expect(plain(formatClock(at))).toBe("3:30 PM");
    expect(dayInWords(at)).toBe("Thursday, December 31");
    setRegionLocale("de-DE");
    expect(formatNumber(1234.5)).toBe("1.234,5");
    expect(dayInWords(at)).toBe("Thursday 31 December");
  });

  it("is a time of day as the editors hold it", () => {
    setRegionLocale(BRITISH);
    expect(["09:00", "24:00", "later"].map(formatHM)).toEqual(["09:00", "24:00", "later"]);
    setRegionLocale(AMERICAN);
    expect(["09:00", "24:00", "later"].map((t) => plain(formatHM(t)))).toEqual([
      "9:00 AM",
      "12:00 AM",
      "later",
    ]);
  });
});

describe("times in words somebody else wrote", () => {
  it("stay as they are on a 24-hour clock", () => {
    setRegionLocale(BRITISH);
    expect(writeTimes("Lunch at 13:00")).toBe("Lunch at 13:00");
  });

  it("go on the 12-hour one, but only times", () => {
    setRegionLocale(AMERICAN);
    const written = (text: string) => plain(writeTimes(text));
    expect(written("Lunch at 13:00, then 15:30-16:00.")).toBe(
      "Lunch at 1:00 PM, then 3:30 PM-4:00 PM.",
    );
    for (const kept of [
      "at 03:30 PM",
      "UTC-05:00",
      "12:30:45",
      "a score of 3:2",
      "[plan](https://x.example/13:00)",
    ])
      expect(written(kept)).toBe(kept);
  });

  it("go with the dates", () => {
    setRegionLocale(AMERICAN);
    expect(plain(writeDates("Due 2031-01-02 at 15:30"))).toBe("Due 02-01-2031 at 3:30 PM");
  });
});
