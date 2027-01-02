// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { addDays } from "./days";
import { hasAnything } from "./figures";
import { moodDays, moodIn, spreadOf, weekdaysOf, wordFor } from "./moods";
import { ANSWER, MOODS, TODAY } from "./testing";

const last = (days: number) => ({ from: addDays(TODAY, 1 - days), to: addDays(TODAY, 1) });

describe("moods", () => {
  it("count a day once, however often one was logged on it", () => {
    // Wednesday 4, and Thursday 5 and 1.
    expect(moodDays(MOODS, last(2))).toEqual([
      { day: TODAY, mood: 3 },
      { day: "2026-03-04", mood: 4 },
    ]);
    expect(moodIn(MOODS, last(2))).toBe(3.5);
    expect(moodIn(ANSWER, last(2))).toBeNull();
    expect(hasAnything({ ...MOODS, days: [], sessions: [] }, last(1))).toBe(true);
  });

  it("are spread over the five steps, each in the person's own words", () => {
    const spread = spreadOf([
      ...MOODS.moods.slice(0, 5),
      { ...MOODS.moods[2], name: "fine" },
      { ...MOODS.moods[2], name: "fine" },
      { ...MOODS.moods[2], name: "fine" },
    ]);
    expect(spread.map(({ step, names, entries }) => [step, names, entries])).toEqual([
      [5, ["splendid"], 1],
      [4, ["fine", "pretty good"], 5],
      [3, ["meh"], 1],
      [2, [], 0],
      [1, ["low"], 1],
    ]);
    expect([5, 4, 3, 2, 1].map((step) => wordFor(MOODS, step))).toEqual([
      "splendid",
      "pretty good",
      "meh",
      null,
      "low",
    ]);
  });

  it("say something of the weekdays from fourteen days on, Monday first", () => {
    expect(weekdaysOf(MOODS, last(13))).toBeNull();
    const weekdays = weekdaysOf(MOODS, last(14));
    expect(weekdays?.map(({ mood, days }) => [mood, days])).toEqual([
      [3, 2],
      [4, 2],
      [4, 2],
      [3.5, 2],
      [4, 2],
      [4, 2],
      [4, 2],
    ]);
  });
});
