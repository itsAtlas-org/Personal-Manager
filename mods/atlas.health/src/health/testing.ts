// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Invented figures for the tests: the week of Monday 2 March 2026, looked at on its Thursday, and a little of the one
// before. Ships nowhere.

import type { HealthAnswer, HealthDay } from "../../../../src/kit/healthData";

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
};
