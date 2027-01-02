// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Invented figures for the tests: the week of Monday 2 March 2026, looked at on its Thursday, and a little of the one
// before. Ships nowhere.

import type {
  HealthAnswer,
  HealthDay,
  MoodEntry,
  SleepSession,
} from "../../../../src/kit/healthData";
import type { TripsOfMod } from "../../../../src/kit/tripData";
import { addDays, dateOf } from "./days";

export const TODAY = "2026-03-05";

const day = (day: string, figures: HealthDay["figures"]): HealthDay => ({ day, figures });
const at = (when: string) => Date.parse(`${when}:00Z`) / 1000;

export const ANSWER: HealthAnswer = {
  first: "2024-05-01",
  last: TODAY,
  sources: ["google", "strava"],
  days: [
    day("2026-02-24", { steps: 6000, resting_heart_rate: 60 }),
    day("2026-02-25", { steps: 8000 }),
    day("2026-03-02", { steps: 10000, distance: 7400, resting_heart_rate: 58, weight: 70.4 }),
    day("2026-03-03", { steps: 5000, distance: 3600, resting_heart_rate: 56 }),
    day("2026-03-05", { steps: 900, distance: 640 }),
  ],
  sessions: [
    {
      kind: "sleep",
      day: "2026-03-05",
      start: at("2026-03-04T22:45"),
      end: at("2026-03-05T05:45"),
      offset: 60,
      from: ["google"],
      nap: false,
    },
    {
      kind: "workout",
      day: "2026-03-03",
      start: at("2026-03-03T17:00"),
      end: at("2026-03-03T18:00"),
      offset: 60,
      from: ["google", "strava"],
      activity: "running",
      title: "Evening run",
      moving: 3300,
      distance: 10020,
      average_heart_rate: 151,
    },
    {
      kind: "sleep",
      day: "2026-03-03",
      start: at("2026-03-03T12:00"),
      end: at("2026-03-03T12:30"),
      offset: 60,
      from: ["google"],
      asleep: 25,
      nap: true,
    },
    {
      kind: "sleep",
      day: "2026-03-03",
      start: at("2026-03-02T22:30"),
      end: at("2026-03-03T06:00"),
      offset: 60,
      from: ["google"],
      asleep: 420,
      awake: 30,
      deep: 90,
      light: 230,
      rem: 100,
      nap: false,
    },
    {
      kind: "workout",
      day: "2026-02-25",
      start: at("2026-02-25T06:00"),
      end: at("2026-02-25T06:20"),
      offset: 60,
      from: ["strava"],
      activity: "box_fitness",
    },
  ],
  moods: [],
  moodNames: [],
};

/** Four months up to TODAY, as even as no watch ever measures: what is usual and what changed can be told by eye. The
 *  last four weeks have 2,000 steps a day more than the twelve before. */
export const MONTHS: HealthAnswer = (() => {
  const all = Array.from({ length: 113 }, (_, i) => addDays(TODAY, i - 112));
  const wave = (i: number) => [-1, 0, 1][i % 3];
  return {
    first: all[0],
    last: TODAY,
    sources: ["google"],
    days: all.map((d, i) =>
      day(
        d,
        d === TODAY
          ? { steps: 900, resting_heart_rate: 66, breathing_rate: 14, weight: 70 }
          : {
              steps: (i < 84 ? 6000 : 8000) + wave(i) * 500,
              resting_heart_rate: 58 + wave(i) * 2,
              breathing_rate: 14 + wave(i) * 0.5,
            },
      ),
    ),
    sessions: all.map((d, i): SleepSession => {
      const from = at(`${d}T00:00`) + (d === TODAY ? 60 : wave(i) * 15) * 60;
      const end = at(`${d}T07:00`);
      return {
        kind: "sleep",
        day: d,
        start: from,
        end,
        offset: 0,
        from: ["google"],
        nap: false,
        awake: 20,
        deep: 80,
        rem: 100,
        light: (end - from) / 60 - 200,
      };
    }),
    moods: [],
    moodNames: [],
  };
})();

/** Beside those: a week in Lisbon and Porto that ended three days before TODAY, and a weekend with no trip for it. */
export const TRIPS: TripsOfMod[] = [
  {
    mod: "atlas.travel",
    trips: [{ name: "Portugal", from: "2026-02-24", to: "2026-03-02" }],
    towns: [
      { town: "Leeds", country: "GB", from: "2026-01-10", to: "2026-01-11" },
      { town: "Lisbon", country: "PT", from: "2026-02-24", to: "2026-02-27" },
      { town: "Porto", country: "PT", from: "2026-02-28", to: "2026-03-02" },
    ],
  },
];

/** MONTHS with what a holiday does: twice the steps on the trip's days, and bed an hour later. */
export const HOLIDAY: HealthAnswer = (() => {
  const [{ from, to }] = TRIPS[0].trips;
  const away = (d: string) => d >= from && d <= to;
  return {
    ...MONTHS,
    days: MONTHS.days.map((d) => (away(d.day) ? day(d.day, { ...d.figures, steps: 16000 }) : d)),
    sessions: MONTHS.sessions.map((s) =>
      s.kind === "sleep" && s.light !== undefined && s.day > from && away(s.day)
        ? { ...s, start: s.start + 3600, light: s.light - 60 }
        : s,
    ),
  };
})();

/** The same months with moods: a good one on every day but Mondays, which are meh, and TODAY with two entries. */
export const MOODS: HealthAnswer = (() => {
  const entry = (day: string, name: string, step: MoodEntry["step"]): MoodEntry => ({
    day,
    time: "21:30",
    name,
    step,
    activities: [],
    from: "daylio",
  });
  const moods = MONTHS.days
    .filter(({ day }) => day !== TODAY)
    .map(({ day }) =>
      dateOf(day).getDay() === 1 ? entry(day, "meh", 3) : entry(day, "pretty good", 4),
    )
    .reverse();
  const today: MoodEntry[] = [
    { ...entry(TODAY, "splendid", 5), time: "20:05", activities: ["reading", "garden"] },
    { ...entry(TODAY, "low", 1), time: undefined, title: "Rain", note: "It rained.\nAll day." },
  ];
  return {
    ...MONTHS,
    sources: [...MONTHS.sources, "daylio"],
    moods: [...today, ...moods],
    moodNames: [
      { step: 4, name: "pretty good" },
      { step: 3, name: "meh" },
      { step: 1, name: "low" },
      { step: 5, name: "splendid" },
    ],
  };
})();
