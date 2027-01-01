// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { HealthAnswer } from "../../../../src/kit/healthData";
import { addDays, stretchOf } from "./days";
import {
  BODY,
  figureIn,
  figuresIn,
  hasAnything,
  minutesOf,
  MOVEMENT,
  napsIn,
  nightIn,
  scaleOf,
  workoutsIn,
} from "./figures";
import { ANSWER, TODAY } from "./testing";

const WEEK = stretchOf("week", TODAY);
const on = (day: string) => ({ from: day, to: addDays(day, 1) });

describe("figures", () => {
  it("averages the days that have one, without today for what is still being counted", () => {
    expect(figureIn(ANSWER, "steps", WEEK, TODAY)).toBe(7500);
    expect(figureIn(ANSWER, "steps", on(TODAY), TODAY)).toBe(900);
    expect(figureIn(ANSWER, "steps", on("2026-03-04"), TODAY)).toBeNull();
    // A pulse taken today is as good as yesterday's.
    expect(figureIn(ANSWER, "resting_heart_rate", WEEK, "2026-03-03")).toBe(57);
  });

  it("offers only what the days have", () => {
    expect(figuresIn(MOVEMENT, ANSWER, WEEK)).toEqual(["steps", "distance"]);
    expect(figuresIn(BODY, ANSWER, WEEK)).toEqual(["resting_heart_rate", "weight"]);
    expect(hasAnything(ANSWER, WEEK)).toBe(true);
    expect(hasAnything(ANSWER, stretchOf("week", "2026-01-05"))).toBe(false);
  });
});

describe("nights", () => {
  it("has the stages a source told apart, and the nap beside it", () => {
    expect(nightIn(ANSWER, on("2026-03-03"))).toMatchObject({
      asleep: 420,
      awake: 30,
      stages: { deep: 90, light: 230, rem: 100 },
    });
    expect(napsIn(ANSWER, on("2026-03-03"))).toBe(25);
  });

  it("takes the time in bed where nothing else is known, and a night with stages for the average's", () => {
    expect(nightIn(ANSWER, on(TODAY))).toMatchObject({ asleep: 420, awake: null, stages: null });
    expect(nightIn(ANSWER, WEEK)).toEqual({
      asleep: 420,
      awake: 30,
      stages: { deep: 90, light: 230, rem: 100 },
      bed: null,
    });
    expect(nightIn(ANSWER, on("2026-03-04"))).toBeNull();
  });

  it("adds up a night that was broken off and went on", () => {
    const part = (start: number, end: number) => ({
      kind: "sleep" as const,
      day: TODAY,
      start: start * 60,
      end: end * 60,
      offset: 0,
      from: [],
      deep: 10,
      light: 20,
      nap: false,
    });
    const answer: HealthAnswer = { ...ANSWER, sessions: [part(200, 260), part(0, 100)] };
    expect(nightIn(answer, on(TODAY))).toEqual({
      asleep: 60,
      awake: null,
      stages: { deep: 20, light: 40, rem: 0 },
      bed: { start: 0, end: 260 * 60, offset: 0 },
    });
  });
});

it("a workout's time is without its pauses where that is known", () => {
  expect(workoutsIn(ANSWER, WEEK).map(minutesOf)).toEqual([55]);
  expect(workoutsIn(ANSWER, stretchOf("week", "2026-02-25")).map(minutesOf)).toEqual([20]);
});

describe("the lines of a chart", () => {
  it("begin at 0 for bars, are round, and go past the longest", () => {
    expect(scaleOf([8123, 4000], { zero: true })).toEqual([0, 2500, 5000, 7500, 10000]);
    expect(scaleOf([0.3], { zero: true })).toEqual([0, 0.1, 0.2, 0.3]);
    for (const most of [1, 7, 23, 99, 101, 12345, 80.5]) {
      const lines = scaleOf([most], { zero: true });
      expect(lines[0]).toBe(0);
      expect(lines[lines.length - 1]).toBeGreaterThanOrEqual(most);
      expect(lines.length).toBeGreaterThan(2);
      expect(lines.length).toBeLessThan(7);
    }
    expect(scaleOf([0, 0], { zero: true }).length).toBeGreaterThan(1);
    expect(scaleOf([], { zero: true }).length).toBeGreaterThan(1);
  });

  it("begin near the lowest for a line, one value alone included", () => {
    const lines = scaleOf([70.1, 71.4], { zero: false });
    expect(lines[0]).toBeGreaterThan(65);
    expect(lines[0]).toBeLessThanOrEqual(70.1);
    expect(lines[lines.length - 1]).toBeGreaterThanOrEqual(71.4);
    const alone = scaleOf([70], { zero: false });
    expect(alone[alone.length - 1]).toBeGreaterThan(alone[0]);
  });
});
