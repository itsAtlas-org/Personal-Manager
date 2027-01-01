// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page works out of the moods somebody logged in an app. Pure. A day with several entries counts once, as their
// average, so that a day written about often weighs no more than another. There is no score for how steady a mood is:
// on five steps it would mostly say the average again.

import {
  MOOD_STEPS,
  type HealthAnswer,
  type MoodEntry,
  type MoodStep,
} from "../../../../src/kit/healthData";
import { dateOf, inside, type Stretch } from "./days";

const mean = (all: readonly number[]): number => all.reduce((a, b) => a + b, 0) / all.length;

export const moodsIn = (answer: HealthAnswer, stretch: Stretch): MoodEntry[] =>
  answer.moods.filter(({ day }) => inside(day, stretch));

/** Each day that has one, with the average of its moods. */
export function moodDays(answer: HealthAnswer, stretch: Stretch): { day: string; mood: number }[] {
  const byDay = new Map<string, number[]>();
  for (const { day, step } of moodsIn(answer, stretch))
    byDay.set(day, [...(byDay.get(day) ?? []), step]);
  return [...byDay].map(([day, steps]) => ({ day, mood: mean(steps) }));
}

/** The average of the days, null for none. */
export function moodIn(answer: HealthAnswer, stretch: Stretch): number | null {
  const days = moodDays(answer, stretch);
  return days.length === 0 ? null : mean(days.map(({ mood }) => mood));
}

export interface Share {
  step: MoodStep;
  /** The person's own words for it, the one they use most first. */
  names: string[];
  entries: number;
}

/** How many entries each step has, the best first. */
export function spreadOf(moods: readonly MoodEntry[]): Share[] {
  return [...MOOD_STEPS].reverse().map((step) => {
    const count = new Map<string, number>();
    const here = moods.filter((m) => m.step === step);
    for (const { name } of here) count.set(name, (count.get(name) ?? 0) + 1);
    return {
      step,
      names: [...count].sort(([, a], [, b]) => b - a).map(([name]) => name),
      entries: here.length,
    };
  });
}

/** What a step is called, in everything PM was asked for: the word the person uses most, null where they use none. */
export const wordFor = (answer: HealthAnswer, step: number): string | null =>
  spreadOf(answer.moods).find((s) => s.step === step)?.names[0] ?? null;

export interface Weekday {
  /** A day of that name, for its name. */
  day: string;
  /** How many of them have a mood. */
  days: number;
  mood: number | null;
  spread: Share[];
}

/** As few days as say anything about a weekday: two of each. */
export const WEEKDAYS_NEED = 14;

/** Monday to Sunday, as in PM's Calendar. Null for too few days. */
export function weekdaysOf(answer: HealthAnswer, stretch: Stretch): Weekday[] | null {
  const days = moodDays(answer, stretch);
  if (days.length < WEEKDAYS_NEED) return null;
  const on = (day: string) => (dateOf(day).getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, n) => {
    const these = days.filter(({ day }) => on(day) === n);
    return {
      // 2 March 2026 was a Monday.
      day: `2026-03-0${n + 2}`,
      days: these.length,
      mood: these.length === 0 ? null : mean(these.map(({ mood }) => mood)),
      spread: spreadOf(moodsIn(answer, stretch).filter(({ day }) => on(day) === n)),
    };
  });
}
