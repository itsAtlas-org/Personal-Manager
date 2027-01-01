// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { HealthAnswer, MoodEntry, SleepSession } from "../../../../src/kit/healthData";
import { betterDays, chanceOf, DAYS_NEED, surely } from "./better";
import { addDays } from "./days";

const FROM = "2025-01-01";
const ALL = { from: FROM, to: "2027-01-01" };
type Step = MoodEntry["step"];
const entry = (n: number, step: Step, activities: string[]): MoodEntry => ({
  day: addDays(FROM, n),
  name: "a word",
  step,
  activities,
  from: "daylio",
});
const night = (n: number, asleep: number): SleepSession => {
  const end = Date.parse(`${addDays(FROM, n)}T07:00:00Z`) / 1000;
  return {
    kind: "sleep",
    day: addDays(FROM, n),
    start: end - asleep * 60,
    end,
    offset: 0,
    from: ["whoop"],
    asleep,
    nap: false,
  };
};
const answer = (moods: MoodEntry[], sessions: SleepSession[] = []): HealthAnswer => ({
  first: FROM,
  last: FROM,
  sources: [],
  days: [],
  sessions,
  moods,
  moodNames: [],
});
const days = <T>(n: number, of: (n: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => of(i));

/** The same numbers every time, and no pattern in them. */
function dice(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("what goes with better days", () => {
  const garden = (n: number) => n % 3 === 0;
  // Cooked and not by turns, whatever the mood: nothing to say of it.
  const moods = days(120, (n) =>
    entry(n, garden(n) ? 5 : n % 2 ? 4 : 3, [
      garden(n) ? "garden" : "office",
      ...(n % 4 < 2 ? ["cooking"] : []),
    ]),
  );

  it("names the activity, with the days with it and without it", () => {
    const { days, first, looked, found } = betterDays(answer(moods), ALL);
    expect([days, first, looked]).toEqual([120, FROM, 3]);
    expect(found).toEqual([
      {
        what: { activity: "garden" },
        with: { days: 40, mood: 5 },
        without: { days: 80, mood: 3.5 },
      },
    ]);
  });

  it("looks at what goes with lower days and never names it", () => {
    const { looked, found } = betterDays(
      answer(days(120, (n) => entry(n, garden(n) ? 1 : 4, [garden(n) ? "tax" : "home"]))),
      ALL,
    );
    expect(looked).toBe(2);
    expect(found.map(({ what }) => what)).toEqual([{ activity: "home" }]);
  });

  it("needs enough days of both", () => {
    const few = (n: number) =>
      betterDays(
        answer(
          days(60, (i) => entry(i, i % 2 && i < 2 * n ? 5 : 3, [i % 2 && i < 2 * n ? "a" : "b"])),
        ),
        ALL,
      );
    expect(few(DAYS_NEED - 1)).toMatchObject({ looked: 0, found: [] });
    expect(few(DAYS_NEED).found.map(({ what }) => what)).toEqual([{ activity: "a" }]);
  });

  it("compares a day with its own month only, so a good summer is no proof", () => {
    // Swimming on every day of a good June and July, and on none of a poor winter's.
    const summer = days(212, (n) => (n >= 151 ? entry(n, 5, ["swim"]) : entry(n, 2, ["walk"])));
    expect(betterDays(answer(summer), ALL)).toMatchObject({ looked: 0, found: [] });
  });

  it("leaves out the days without any activity, which say nothing of what there was", () => {
    const bare = days(120, (n) => entry(n, garden(n) ? 5 : 3, garden(n) ? ["garden"] : []));
    expect(betterDays(answer(bare), ALL)).toMatchObject({ days: 120, looked: 0 });
  });

  it("knows a longer night before, by the person's own nights", () => {
    const { found } = betterDays(
      answer(
        days(59, (n) => entry(n, n % 2 ? 4 : 3, [])),
        days(59, (n) => night(n, n % 2 ? 480 : 380)),
      ),
      ALL,
    );
    expect(found).toEqual([
      { what: { asleep: 480 }, with: { days: 29, mood: 4 }, without: { days: 30, mood: 3 } },
    ]);
  });

  it("names a difference only when it is large enough to mean something", () => {
    const hair = days(700, (n) => entry(n, n % 2 && n % 12 < 2 ? 4 : 3, [n % 2 ? "odd" : "even"]));
    expect(betterDays(answer(hair), ALL).found).toEqual([]);
  });

  it("finds next to nothing where there is nothing, also when moods and habits come in runs", () => {
    let wrong = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const roll = dice(seed);
      let mood = 3;
      const on = days(12, () => false);
      const chance = days(240, (n) => {
        if (roll() < 0.5) mood = 1 + Math.floor(roll() * 5);
        on.forEach((was, i) => (on[i] = roll() < 0.5 ? roll() < 0.4 : was));
        return entry(n, mood as Step, ["day", ...on.flatMap((has, i) => (has ? [`a${i}`] : []))]);
      });
      if (betterDays(answer(chance), ALL).found.length > 0) wrong += 1;
    }
    expect(wrong).toBeLessThanOrEqual(4);
  });
});

it("knows how often chance alone goes that far", () => {
  expect(chanceOf(0)).toBeCloseTo(1, 5);
  expect(chanceOf(1.959964)).toBeCloseTo(0.05, 5);
  expect(chanceOf(-2.575829)).toBeCloseTo(0.01, 5);
});

it("asks for more the more there was to look at", () => {
  expect(surely([0.03])).toEqual([true]);
  expect(surely([0.5, 0.03, 0.9])).toEqual([false, false, false]);
  // Benjamini and Hochberg: the second needs 0.1 / 4.
  expect(surely([0.02, 0.4, 0.001, 0.9])).toEqual([true, false, true, false]);
  expect(surely([])).toEqual([]);
});
