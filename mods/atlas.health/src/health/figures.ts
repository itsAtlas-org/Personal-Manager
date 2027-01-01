// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page works out of PM's answer: a step's figures, averages and nights. Pure. Nothing here says what is
// good or bad: the page shows numbers and leaves the rest to the person and their doctor.

import type {
  HealthAnswer,
  HealthFigure,
  SleepSession,
  WorkoutSession,
} from "../../../../src/kit/healthData";
import { dateOf, type Step, type Stretch } from "./days";
import { USUAL_DAYS, type DayValue } from "./usual";

/** What is counted over a day. Today's is not finished. */
export const MOVEMENT = [
  "steps",
  "active_minutes",
  "distance",
  "energy",
] as const satisfies readonly HealthFigure[];
/** What is measured. */
export const BODY = [
  "resting_heart_rate",
  "heart_rate_variability",
  "weight",
  "recovery",
  "strain",
  "breathing_rate",
  "blood_oxygen",
  "skin_temperature",
  "body_fat",
  "vo2_max",
] as const satisfies readonly HealthFigure[];
export type Movement = (typeof MOVEMENT)[number];
export type Body = (typeof BODY)[number];

export const isMovement = (figure: HealthFigure): figure is Movement =>
  (MOVEMENT as readonly HealthFigure[]).includes(figure);

const inside = (day: string, { from, to }: Stretch): boolean => day >= from && day < to;

const mean = (all: readonly number[]): number | null =>
  all.length === 0 ? null : all.reduce((a, b) => a + b, 0) / all.length;

/** The day's figure, or the average of the days that have one; null for none. A day still going on is left out of
 *  an average of what is counted, which it would only pull down. */
export function figureIn(
  answer: HealthAnswer,
  figure: HealthFigure,
  stretch: Stretch,
  today: string,
): number | null {
  const all = answer.days.flatMap(({ day, figures }) => {
    const value = figures[figure];
    return inside(day, stretch) && value !== undefined ? [{ day, value }] : [];
  });
  const over = isMovement(figure) ? all.filter(({ day }) => day !== today) : all;
  return mean((over.length > 0 ? over : all).map(({ value }) => value));
}

/** The figures of `of` that the stretch has any of. */
export const figuresIn = <F extends HealthFigure>(
  of: readonly F[],
  answer: HealthAnswer,
  stretch: Stretch,
): F[] =>
  of.filter((figure) =>
    answer.days.some(({ day, figures }) => inside(day, stretch) && figures[figure] !== undefined),
  );

/** From the bottom of a bar to its top, the deepest first (palette.ts). */
export const STAGES = ["deep", "light", "rem"] as const;
export type Stage = (typeof STAGES)[number];

/** One night, or the average of a month's. Minutes. */
export interface Night {
  asleep: number;
  awake: number | null;
  /** Null when no source told the stages apart. */
  stages: Record<Stage, number> | null;
  /** Unix seconds, and only of one night. */
  bed: { start: number; end: number; offset: number } | null;
}

const isSleep = (s: HealthAnswer["sessions"][number]): s is SleepSession => s.kind === "sleep";

/** How long a sleep was: what the source says, else its stages, else the time in bed less what it lay awake. */
function asleepIn(s: SleepSession): number {
  const stages = (s.deep ?? 0) + (s.light ?? 0) + (s.rem ?? 0);
  return s.asleep ?? (stages > 0 ? stages : Math.max(0, (s.end - s.start) / 60 - (s.awake ?? 0)));
}

/** The night that ended on `day`. One that was broken off and went on is added up. */
function nightOf(sleeps: readonly SleepSession[]): Night {
  const sum = (of: (s: SleepSession) => number | undefined) =>
    sleeps.reduce((all, s) => all + (of(s) ?? 0), 0);
  const staged = sleeps.every((s) => STAGES.some((stage) => s[stage] !== undefined));
  const first = sleeps.reduce((a, b) => (a.start < b.start ? a : b));
  const last = sleeps.reduce((a, b) => (a.end > b.end ? a : b));
  return {
    asleep: sleeps.reduce((all, s) => all + asleepIn(s), 0),
    awake: sleeps.some((s) => s.awake !== undefined) ? sum((s) => s.awake) : null,
    stages: staged
      ? { deep: sum((s) => s.deep), light: sum((s) => s.light), rem: sum((s) => s.rem) }
      : null,
    bed: { start: first.start, end: last.end, offset: last.offset },
  };
}

/** Each night by the day it ended on, naps left out. */
function nightsIn(answer: HealthAnswer, stretch: Stretch): Map<string, Night> {
  const byDay = new Map<string, SleepSession[]>();
  for (const s of answer.sessions) {
    if (!isSleep(s) || s.nap || !inside(s.day, stretch)) continue;
    byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
  }
  return new Map([...byDay].map(([day, sleeps]) => [day, nightOf(sleeps)]));
}

/** The night of a day, or the average night of more; null for none. Naps are no part of it. */
export function nightIn(answer: HealthAnswer, stretch: Stretch): Night | null {
  const nights = [...nightsIn(answer, stretch).values()];
  if (nights.length < 2) return nights[0] ?? null;
  const staged = nights.flatMap((n) => (n.stages ? [n.stages] : []));
  const part = (stage: Stage) => mean(staged.map((s) => s[stage])) ?? 0;
  const asleep = mean(nights.map((n) => n.asleep)) ?? 0;
  return {
    asleep,
    awake: mean(nights.flatMap((n) => (n.awake === null ? [] : [n.awake]))),
    // Of the nights that have them, unless those are the few.
    stages:
      2 * staged.length >= nights.length
        ? { deep: part("deep"), light: part("light"), rem: part("rem") }
        : null,
    bed: null,
  };
}

const EVER: Stretch = { from: "", to: "~" };

/** All of PM's answer about one figure, day by day, for usual.ts. Today's is left out of what is still counted. */
export const seriesOf = (answer: HealthAnswer, figure: HealthFigure, today: string): DayValue[] =>
  answer.days.flatMap(({ day, figures }) => {
    const value = figures[figure];
    return value === undefined || (isMovement(figure) && day === today) ? [] : [{ day, value }];
  });

/** The same of the minutes asleep. */
export const sleepSeries = (answer: HealthAnswer): DayValue[] =>
  [...nightsIn(answer, EVER)].map(([day, night]) => ({ day, value: night.asleep }));

/** And of one stage, of the nights that tell them apart. */
export const stageSeries = (answer: HealthAnswer, stage: Stage): DayValue[] =>
  [...nightsIn(answer, EVER)].flatMap(([day, { stages }]) =>
    stages ? [{ day, value: stages[stage] }] : [],
  );

/** From going to bed to getting up, in minutes from the midnight that `day` begins with: an evening is less than 0. */
export function bedOf(night: Night | null, day: string): { from: number; to: number } | null {
  if (!night?.bed) return null;
  const { start, end, offset } = night.bed;
  const d = dateOf(day);
  const midnight = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 60_000;
  const at = (seconds: number) => Math.floor(seconds / 60) + offset - midnight;
  return { from: at(start), to: at(end) };
}

/** When the person went to bed and got up in a stretch, on average of its nights; null for none. */
export function bedIn(answer: HealthAnswer, stretch: Stretch): { from: number; to: number } | null {
  const beds = [...nightsIn(answer, stretch)].flatMap(([day, night]) => bedOf(night, day) ?? []);
  const [from, to] = [mean(beds.map((b) => b.from)), mean(beds.map((b) => b.to))];
  return from === null || to === null ? null : { from, to };
}

export const bedSeries = (answer: HealthAnswer): { from: DayValue[]; to: DayValue[] } => {
  const all = [...nightsIn(answer, EVER)].flatMap(([day, night]) => {
    const bed = bedOf(night, day);
    return bed ? [{ day, bed }] : [];
  });
  return {
    from: all.map(({ day, bed }) => ({ day, value: bed.from })),
    to: all.map(({ day, bed }) => ({ day, value: bed.to })),
  };
};

/** What isn't measured every day: the last one stands until there is another. */
const LASTING: readonly HealthFigure[] = ["weight", "body_fat", "vo2_max"];

/** The figure on `day`, or of what isn't measured every day the last one in the thirty days before. */
export function latestOn(
  all: readonly DayValue[],
  figure: HealthFigure,
  day: string,
  earliest: string,
): DayValue | null {
  const from = LASTING.includes(figure) ? earliest : day;
  return all.reduce<DayValue | null>(
    (last, one) =>
      one.day >= from && one.day <= day && (last === null || one.day > last.day) ? one : last,
    null,
  );
}
export const LASTS_DAYS = USUAL_DAYS;

/** The last digit the page shows of a figure, in the figure's own unit: less is no difference (usual.ts). */
const FINE: readonly HealthFigure[] = [
  "weight",
  "strain",
  "breathing_rate",
  "skin_temperature",
  "body_fat",
  "vo2_max",
];
export const stepOf = (figure: HealthFigure): number =>
  figure === "distance" ? 100 : FINE.includes(figure) ? 0.1 : 1;

/** Minutes of the naps in it. */
export const napsIn = (answer: HealthAnswer, stretch: Stretch): number =>
  answer.sessions
    .filter(isSleep)
    .filter((s) => s.nap && inside(s.day, stretch))
    .reduce((all, s) => all + asleepIn(s), 0);

/** Newest first. */
export const workoutsIn = (answer: HealthAnswer, stretch: Stretch): WorkoutSession[] =>
  answer.sessions.filter(
    (s): s is WorkoutSession => s.kind === "workout" && inside(s.day, stretch),
  );

/** Minutes a workout took, without the pauses where the source knows them. */
export const minutesOf = (w: WorkoutSession): number => (w.moving ?? w.end - w.start) / 60;

/** Whether there is anything at all to show for it. */
export const hasAnything = (answer: HealthAnswer, stretch: Stretch): boolean =>
  answer.days.some(({ day }) => inside(day, stretch)) ||
  answer.sessions.some(({ day }) => inside(day, stretch));

/** The lines across a chart and what its top and bottom stand for: round steps, three to five of them. `zero`
 *  for bars, whose length has to mean something; a line may begin anywhere. */
export function scaleOf(
  values: readonly number[],
  { zero, rounds = [1, 2, 2.5, 5, 10] }: { zero: boolean; rounds?: readonly number[] },
): number[] {
  const most = Math.max(...values, 0);
  const high = zero ? most : Math.max(...values);
  const low = zero ? 0 : Math.min(...values);
  const wide = zero ? most || 1 : Math.max(high - low, Math.abs(high) * 0.02, 1);
  const power = 10 ** Math.floor(Math.log10(wide / 3));
  const fits = (step: number) => wide / step <= 4;
  const step = rounds.map((r) => r * power).find(fits) ?? rounds[rounds.length - 1] * power;
  const from = zero ? 0 : Math.floor(low / step) * step;
  const lines = [from];
  // Not by adding up: 0.1 and 0.2 make 0.30000000000000004.
  while (lines[lines.length - 1] < high || lines.length < 2)
    lines.push(Number((from + lines.length * step).toFixed(6)));
  return lines;
}

/** Each step of the chart with what it has. */
export const along = <T>(steps: readonly Step[], of: (step: Step) => T): { step: Step; has: T }[] =>
  steps.map((step) => ({ step, has: of(step) }));
