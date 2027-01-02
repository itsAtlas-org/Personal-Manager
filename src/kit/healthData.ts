// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How the person walked, slept and trained (mod API 1.18) and how they felt (1.24), as a mod's page sees it: the names,
// the shapes and the strict reader. First-party only, and outside the mod API's stability promise. `tests/health-data-fixtures.json`
// holds the examples that the reader here and PM's Rust side (`src-tauri/src/mods/api/health_calls.rs`) must both
// agree with.
//
// The reader throws on anything but the shape written here, so a PM that answers something else is an error at the
// call. A field, a figure or a source it doesn't know is left out, because a later PM may add one.
//
// Keep none of it. PM answers afresh each time, so nothing is left behind when a source is removed.

/** Only a first-party mod may ask for it, and one that does may ask for `storage` and `ui.tab` beside it and
 *  nothing else. */
export const HEALTH_PERMISSION = "health.read";

export const HEALTH_CALL = { read: "health.read" } as const;

/** `health.changed`: ask again. It says nothing of what changed. */
export const HEALTH_EVENT = { changed: "health.changed" } as const;

/** The most days one answer covers. */
export const MAX_HEALTH_DAYS = 800;

export const HEALTH_SOURCES = [
  "google",
  "health_connect",
  "whoop",
  "strava",
  "google_export",
  "daylio",
  // What was entered in PM itself.
  "pm",
] as const;
export type HealthSourceKind = (typeof HEALTH_SOURCES)[number];

/** A day's figures: metres, minutes, kilocalories, beats a minute, milliseconds, kilograms, and Whoop's own two; then
 *  breaths a minute, per cent and degrees Celsius asleep, body fat in per cent, and VO2 max in ml a minute and kg. The
 *  last five came after 1.18, so an older PM's answer and an older mod's reader leave them out. */
export const HEALTH_FIGURES = [
  "steps",
  "distance",
  "active_minutes",
  "energy",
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
] as const;
export type HealthFigure = (typeof HEALTH_FIGURES)[number];

export interface HealthDay {
  /** `2026-03-01`, the person's own date. */
  day: string;
  figures: Partial<Record<HealthFigure, number>>;
}

interface Stretch {
  /** The day it counts for: a sleep's is the morning it ended, a workout's the day it began. */
  day: string;
  /** Unix seconds. */
  start: number;
  end: number;
  /** Minutes the person's clock was ahead of UTC. */
  offset: number;
  from: HealthSourceKind[];
}

/** In minutes. What no source says is missing, never 0. */
export interface SleepSession extends Stretch {
  kind: "sleep";
  asleep?: number;
  awake?: number;
  light?: number;
  deep?: number;
  rem?: number;
  nap: boolean;
}

/** In seconds, metres and kilocalories. */
export interface WorkoutSession extends Stretch {
  kind: "workout";
  /** In small letters with `_`: `running`. A name PM doesn't know is the service's own. */
  activity: string;
  title?: string;
  moving?: number;
  distance?: number;
  energy?: number;
  climbed?: number;
  average_heart_rate?: number;
  highest_heart_rate?: number;
  steps?: number;
  strain?: number;
}

/** The steps a mood can be, from the lowest to the best. */
export const MOOD_STEPS = [1, 2, 3, 4, 5] as const;
export type MoodStep = (typeof MOOD_STEPS)[number];

/** An entry from an app that logs moods. */
export interface MoodEntry {
  day: string;
  /** `21:30`, by the person's clock. Missing when the app gives only a day. */
  time?: string;
  /** The person's own word for it. */
  name: string;
  /** Which step the person said it is. */
  step: MoodStep;
  activities: string[];
  title?: string;
  /** Left out of the oldest entries when there are very many. */
  note?: string;
  from: HealthSourceKind;
}

/** `health.read({ from, to })`, `to` being the day after the last. */
export interface HealthAnswer {
  /** The first and last day PM has anything for, in all it has and not only in the days asked for. */
  first: string | null;
  last: string | null;
  sources: HealthSourceKind[];
  /** Oldest first. A day without a figure isn't there. */
  days: HealthDay[];
  /** Newest first. One that several sources have is there once. */
  sessions: (SleepSession | WorkoutSession)[];
  /** Newest first. Since 1.24: an older PM's answer has none. */
  moods: MoodEntry[];
  /** What the person calls each step, the word they use most first. Of everything PM has, not only of these days. */
  moodNames: { step: MoodStep; name: string }[];
}

/** PM answered, but not in the shape above. Its text repeats nothing of the answer. */
export class HealthAnswerError extends Error {
  constructor() {
    super("PM's answer to health.read wasn't in the shape it promises");
    this.name = "HealthAnswerError";
  }
}

const SLEEP_NUMBERS = ["asleep", "awake", "light", "deep", "rem"] as const;
const WORKOUT_NUMBERS = [
  "moving",
  "distance",
  "energy",
  "climbed",
  "average_heart_rate",
  "highest_heart_rate",
  "steps",
  "strain",
] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v);

/** Those of `names` that `raw` has, each of them a number. */
function numbers<K extends string>(
  raw: Record<string, unknown>,
  names: readonly K[],
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const name of names) {
    const value = raw[name];
    if (value === undefined) continue;
    if (!isNumber(value)) throw new HealthAnswerError();
    out[name] = value;
  }
  return out;
}

function readSources(raw: unknown): HealthSourceKind[] {
  if (!Array.isArray(raw)) throw new HealthAnswerError();
  return HEALTH_SOURCES.filter((kind) => raw.includes(kind));
}

function readDay(raw: unknown): HealthDay {
  if (!isRecord(raw) || !isDay(raw.day) || !isRecord(raw.figures)) throw new HealthAnswerError();
  return { day: raw.day, figures: numbers(raw.figures, HEALTH_FIGURES) };
}

function readSession(raw: unknown): SleepSession | WorkoutSession {
  if (
    !isRecord(raw) ||
    !isDay(raw.day) ||
    !isNumber(raw.start) ||
    !isNumber(raw.end) ||
    !isNumber(raw.offset)
  ) {
    throw new HealthAnswerError();
  }
  const { day, start, end, offset } = raw;
  const stretch = { day, start, end, offset, from: readSources(raw.from) };
  if (raw.kind === "sleep" && typeof raw.nap === "boolean")
    return { ...stretch, kind: "sleep", ...numbers(raw, SLEEP_NUMBERS), nap: raw.nap };
  if (raw.kind !== "workout" || typeof raw.activity !== "string") throw new HealthAnswerError();
  return {
    ...stretch,
    kind: "workout",
    activity: raw.activity,
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...numbers(raw, WORKOUT_NUMBERS),
  };
}

function readMood(raw: unknown): MoodEntry[] {
  if (!isRecord(raw)) throw new HealthAnswerError();
  const { day, time, name, activities, title, note } = raw;
  const step = MOOD_STEPS.find((s) => s === raw.step);
  if (!isDay(day) || typeof name !== "string" || step === undefined || !Array.isArray(activities))
    throw new HealthAnswerError();
  // From an app that a later PM reads.
  const from = HEALTH_SOURCES.find((kind) => kind === raw.from);
  if (from === undefined) return [];
  return [
    {
      day,
      ...(typeof time === "string" && /^\d\d:\d\d$/.test(time) ? { time } : {}),
      name,
      step,
      activities: activities.filter((a): a is string => typeof a === "string"),
      ...(typeof title === "string" ? { title } : {}),
      ...(typeof note === "string" ? { note } : {}),
      from,
    },
  ];
}

function readMoodName(raw: unknown): HealthAnswer["moodNames"][number] {
  const step = isRecord(raw) ? MOOD_STEPS.find((s) => s === raw.step) : undefined;
  if (!isRecord(raw) || step === undefined || typeof raw.name !== "string")
    throw new HealthAnswerError();
  return { step, name: raw.name };
}

/** `health.read`'s answer. */
export function readHealthAnswer(value: unknown): HealthAnswer {
  if (
    !isRecord(value) ||
    (value.first !== null && !isDay(value.first)) ||
    (value.last !== null && !isDay(value.last)) ||
    !Array.isArray(value.days) ||
    !Array.isArray(value.sessions) ||
    (value.moods !== undefined && !Array.isArray(value.moods)) ||
    (value.moodNames !== undefined && !Array.isArray(value.moodNames))
  ) {
    throw new HealthAnswerError();
  }
  return {
    first: value.first,
    last: value.last,
    sources: readSources(value.sources),
    days: value.days.map(readDay),
    sessions: value.sessions.map(readSession),
    moods: (value.moods ?? []).flatMap(readMood),
    moodNames: (value.moodNames ?? []).map(readMoodName),
  };
}
