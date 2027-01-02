// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What goes with better days: the activities of the days whose mood was higher, and a longer night before them. Pure.
//
// It is easy to find such things where there are none, so this says little, and only when:
// - there are enough days with and without it (`DAYS_NEED`), and the person had it in a month that also has days
//   without it. A day is only ever compared with the days of its own month: a good summer then isn't put down to what
//   somebody happened to do that summer, and neither is an activity that is new in their list;
// - the days differ by more than chance does (van Elteren's test: Wilcoxon's rank sum, month by month). Moods and habits
//   come in runs, a good week or a week away, and a run is less than that many days of proof, so it counts for less;
//   and it is corrected for how many things were looked at (Benjamini and Hochberg);
// - the difference is large enough to mean something (`STEPS_NEED`).
// What goes with lower days is counted among what was looked at and never named. Only the day itself counts, but for
// the night: it is the one thing that is well known to show a day later.

import type { HealthAnswer } from "../../../../src/kit/healthData";
import { addDays, type Stretch } from "./days";
import { nightsIn } from "./figures";
import { moodDays, moodsIn } from "./moods";

/** As few days with something, and as few without. */
export const DAYS_NEED = 14;
/** As little as the two averages may differ, in steps of a mood. */
export const STEPS_NEED = 0.2;
/** Of what is named, how much may be chance. */
const CHANCE = 0.05;

export interface Side {
  days: number;
  mood: number;
}
export interface Better {
  /** An activity in the person's own words, or the minutes that a longer night has at least. */
  what: { activity: string } | { asleep: number };
  with: Side;
  without: Side;
}
export interface BetterDays {
  /** How many days with a mood there are. */
  days: number;
  /** The first of them, null for none. */
  first: string | null;
  /** How many things had days enough to be looked at. */
  looked: number;
  /** The largest difference first. */
  found: Better[];
}

interface Day {
  day: string;
  mood: number;
  has: boolean;
}

export function betterDays(answer: HealthAnswer, stretch: Stretch): BetterDays {
  const moods = moodDays(answer, stretch);
  const done = new Map<string, Set<string>>();
  for (const { day, activities } of moodsIn(answer, stretch))
    if (activities.length > 0) done.set(day, new Set([...(done.get(day) ?? []), ...activities]));
  // A day with a mood and no activity at all says nothing about what there was on it.
  const told = moods.flatMap(({ day, mood }) => {
    const activities = done.get(day);
    return activities ? [{ day, mood, activities }] : [];
  });
  const looks: { what: Better["what"]; days: Day[] }[] = [
    ...new Set(told.flatMap(({ activities }) => [...activities])),
  ].map((activity) => ({
    what: { activity },
    days: told.map(({ day, mood, activities }) => ({
      day,
      mood,
      has: activities.has(activity),
    })),
  }));

  const nights = nightsIn(answer, stretch);
  const slept = moods.flatMap(({ day, mood }) => {
    const night = nights.get(day);
    return night ? [{ day, mood, asleep: night.asleep }] : [];
  });
  const lengths = slept.map(({ asleep }) => asleep).sort((a, b) => a - b);
  // The middle one, or where it is the shortest too, the next that is longer: both halves have a night then.
  const asleep = lengths.find((n) => n >= lengths[lengths.length >> 1] && n > lengths[0]);
  if (asleep !== undefined) {
    looks.push({
      what: { asleep },
      days: slept.map(({ day, mood, asleep: n }) => ({ day, mood, has: n >= asleep })),
    });
  }

  const looked = looks.flatMap(({ what, days }) => {
    const told = compared(days);
    return told ? [{ what, ...told }] : [];
  });
  const named = surely(looked.map(({ chance }) => chance));
  return {
    days: moods.length,
    first: moods.reduce<string | null>((a, { day }) => (a === null || day < a ? day : a), null),
    looked: looked.length,
    found: looked
      .filter((l, i) => named[i] && l.higher && l.with.mood - l.without.mood >= STEPS_NEED)
      .sort((a, b) => b.with.mood - b.without.mood - (a.with.mood - a.without.mood))
      .map(({ what, with: yes, without }) => ({ what, with: yes, without })),
  };
}

const sideOf = (days: readonly Day[]): Side => ({
  days: days.length,
  mood: days.reduce((sum, { mood }) => sum + mood, 0) / days.length,
});

/** The days with something beside those without it, in the months that have both. Null for too few. */
function compared(
  days: readonly Day[],
): { with: Side; without: Side; chance: number; higher: boolean } | null {
  const byMonth = new Map<string, Day[]>();
  for (const d of days) {
    const month = d.day.slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), d]);
  }
  const months = [...byMonth.values()].filter(
    (m) => m.some(({ has }) => has) && m.some(({ has }) => !has),
  );
  const all = months.flat();
  const [yes, no] = [all.filter(({ has }) => has), all.filter(({ has }) => !has)];
  if (yes.length < DAYS_NEED || no.length < DAYS_NEED) return null;
  let [above, varies] = [0, 0];
  for (const month of months) {
    const n = month.length;
    const mine = month.filter(({ has }) => has).length;
    const sorted = month.map(({ mood }) => mood).sort((a, b) => a - b);
    let [ranks, ties] = [0, 0];
    for (let i = 0; i < n;) {
      const end = sorted.lastIndexOf(sorted[i]) + 1;
      const same = end - i;
      ranks += ((i + 1 + end) / 2) * month.filter((d) => d.has && d.mood === sorted[i]).length;
      ties += same ** 3 - same;
      i = end;
    }
    const weight = 1 / (n + 1);
    above += weight * (ranks - (mine * (n + 1)) / 2);
    varies += weight ** 2 * ((mine * (n - mine)) / 12) * (n + 1 - ties / (n * (n - 1)));
  }
  const z = varies > 0 ? above / Math.sqrt(varies * runsIn(months)) : 0;
  return { with: sideOf(yes), without: sideOf(no), chance: chanceOf(z), higher: z > 0 };
}

/** How much less the days say because moods and the thing itself come in runs: 1 when a day tells nothing of the next
 *  (Bartlett's factor for two series that each follow their last day). */
function runsIn(months: readonly Day[][]): number {
  const follows = (of: (d: Day) => number): number => {
    let [both, pairs, square, n] = [0, 0, 0, 0];
    for (const month of months) {
      const mean = month.reduce((sum, d) => sum + of(d), 0) / month.length;
      const off = new Map(month.map((d) => [d.day, of(d) - mean]));
      for (const [day, here] of off) {
        square += here ** 2;
        n += 1;
        const next = off.get(addDays(day, 1));
        if (next === undefined) continue;
        both += here * next;
        pairs += 1;
      }
    }
    return pairs === 0 || square === 0 ? 0 : Math.max(0, both / pairs / (square / n));
  };
  const together = Math.min(0.9, follows((d) => d.mood) * follows((d) => Number(d.has)));
  return (1 + together) / (1 - together);
}

/** How often chance alone gives a `z` this far from 0, either way (Abramowitz and Stegun, 26.2.17). */
export function chanceOf(z: number): number {
  const x = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * x);
  const tail =
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return Math.min(1, (2 * Math.exp((-x * x) / 2) * tail) / Math.sqrt(2 * Math.PI));
}

/** Which of them are more than chance, when that many were looked at. */
export function surely(chances: readonly number[]): boolean[] {
  const order = chances.map((_, i) => i).sort((a, b) => chances[a] - chances[b]);
  let last = -1;
  order.forEach((i, rank) => {
    if (chances[i] <= (CHANCE * (rank + 1)) / chances.length) last = rank;
  });
  const named = new Set(order.slice(0, last + 1));
  return chances.map((_, i) => named.has(i));
}
