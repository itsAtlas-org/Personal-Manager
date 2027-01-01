// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The names of what the page shows, and a value with its unit. Miles and pounds where PM's "Region format" is
// American, kilometres and kilograms everywhere else.

import type {
  HealthFigure,
  HealthSourceKind,
  WorkoutSession,
} from "../../../../src/kit/healthData";
import { formatNumber } from "../../../../src/kit/lib/format";
import { AMERICAN, regionLocale } from "../../../../src/kit/lib/region";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import type { Stage } from "./figures";

const american = (): boolean => regionLocale() === AMERICAN;
const rounded = (n: number, places = 0): string => formatNumber(Number(n.toFixed(places)));

const FIGURES: Record<HealthFigure, string> = {
  steps: say("Steps"),
  distance: say("Distance"),
  active_minutes: say("Active time"),
  energy: say("Energy"),
  resting_heart_rate: say("Resting heart rate"),
  heart_rate_variability: say("Heart rate variability"),
  weight: say("Weight"),
  recovery: say("Whoop recovery"),
  strain: say("Whoop strain"),
  breathing_rate: say("Breathing rate"),
  blood_oxygen: say("Blood oxygen"),
  skin_temperature: say("Skin temperature"),
  body_fat: say("Body fat"),
  vo2_max: say("VO2 max"),
};
export const figureName = (figure: HealthFigure): string => FIGURES[figure];

export const STAGE_NAMES: Record<Stage, string> = {
  deep: say("Deep"),
  light: say("Light"),
  rem: say("REM"),
};

/** A day with the town it was spent in. */
export const placed = (day: string, place: string): string => sayCommas([day, place]);

/** "7 h 12 min", "45 min". */
export function timeText(minutes: number): string {
  const all = Math.round(minutes);
  const [h, min] = [Math.floor(all / 60), all % 60];
  if (h === 0) return say("{min} min", { min: formatNumber(min) });
  return min === 0
    ? say("{h} h", { h: formatNumber(h) })
    : say("{h} h {min} min", { h: formatNumber(h), min: formatNumber(min) });
}

export const distanceText = (metres: number): string =>
  american()
    ? say("{n} mi", { n: rounded(metres / 1609.344, 1) })
    : say("{n} km", { n: rounded(metres / 1000, 1) });

/** What a chart's lines count in: the figure's own unit, or the one it is read in. */
export const inChart = (figure: HealthFigure, value: number): number => {
  if (figure === "distance") return value / (american() ? 1609.344 : 1000);
  if (figure === "weight") return american() ? value / 0.45359237 : value;
  if (figure === "skin_temperature") return american() ? (value * 9) / 5 + 32 : value;
  return value;
};

export function figureText(figure: HealthFigure, value: number): string {
  switch (figure) {
    case "steps":
      return rounded(value);
    case "distance":
      return distanceText(value);
    case "active_minutes":
      return timeText(value);
    case "energy":
      return say("{n} kcal", { n: rounded(value) });
    case "resting_heart_rate":
      return say("{n} bpm", { n: rounded(value) });
    case "heart_rate_variability":
      return say("{n} ms", { n: rounded(value) });
    case "weight":
      return american()
        ? say("{n} lb", { n: rounded(inChart(figure, value), 1) })
        : say("{n} kg", { n: rounded(value, 1) });
    case "recovery":
      return say("{n}%", { n: rounded(value) });
    case "strain":
    case "vo2_max":
      return rounded(value, 1);
    case "breathing_rate":
      return say("{n} a minute", { n: rounded(value, 1) });
    case "blood_oxygen":
      return say("{n}%", { n: rounded(value) });
    case "body_fat":
      return say("{n}%", { n: rounded(value, 1) });
    case "skin_temperature":
      return american()
        ? say("{n} °F", { n: rounded(inChart(figure, value), 1) })
        : say("{n} °C", { n: rounded(value, 1) });
  }
}

/** PM's words for what somebody did (`activity` in src-tauri/src/health/mod.rs). */
const ACTIVITIES: Record<string, string> = {
  running: say("Run"),
  trail_running: say("Trail run"),
  treadmill: say("Treadmill"),
  walking: say("Walk"),
  hiking: say("Hike"),
  biking: say("Bike ride"),
  indoor_biking: say("Indoor cycling"),
  mountain_biking: say("Mountain biking"),
  gravel_biking: say("Gravel ride"),
  electric_bike: say("E-bike ride"),
  swimming: say("Swim"),
  open_water_swimming: say("Open water swim"),
  strength_training: say("Strength training"),
  rowing: say("Rowing"),
  skiing: say("Skiing"),
  cross_country_skiing: say("Cross-country skiing"),
  snowboarding: say("Snowboarding"),
  ice_skating: say("Ice skating"),
  soccer: say("Football (soccer)"),
  tennis: say("Tennis"),
  basketball: say("Basketball"),
  golf: say("Golf"),
  yoga: say("Yoga"),
  pilates: say("Pilates"),
  dancing: say("Dancing"),
  hiit: say("Interval training"),
  elliptical: say("Elliptical trainer"),
  stair_climbing: say("Stair climbing"),
  rock_climbing: say("Climbing"),
  meditation: say("Meditation"),
  other: say("Workout"),
};

/** The workout in PM's words, or in the service's own where PM has none: `box_fitness` is "Box fitness". */
export function activityName({ activity }: Pick<WorkoutSession, "activity">): string {
  if (Object.prototype.hasOwnProperty.call(ACTIVITIES, activity)) return ACTIVITIES[activity];
  const words = activity.replace(/_/g, " ").trim();
  return words === "" ? ACTIVITIES.other : words[0].toUpperCase() + words.slice(1);
}

/** As Settings names them. */
const SOURCES: Record<HealthSourceKind, string> = {
  google: "Google Health",
  health_connect: "Health Connect",
  strava: "Strava",
  whoop: "Whoop",
  google_export: say("Google Fit and Fitbit"),
  daylio: "Daylio",
  pm: "PM",
};
export const sourceName = (kind: HealthSourceKind): string => SOURCES[kind];
