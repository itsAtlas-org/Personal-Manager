// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, expect, it } from "vitest";
import healthRs from "../../../../src-tauri/src/health/mod.rs?raw";
import { setRegionLocale } from "../../../../src/kit/lib/region";
import { activityName, distanceText, figureText, inChart, timeText } from "./words";

afterEach(() => setRegionLocale(null));

it("writes miles and pounds for America and metres' kin for everybody else", () => {
  setRegionLocale("en-GB");
  expect([distanceText(10020), figureText("weight", 70.44), inChart("distance", 5000)]).toEqual([
    "10 km",
    "70.4 kg",
    5,
  ]);
  setRegionLocale("en-US");
  expect([distanceText(10020), figureText("weight", 70.44)]).toEqual(["6.2 mi", "155.3 lb"]);
  setRegionLocale("de-DE");
  expect([distanceText(10460), figureText("steps", 8123)]).toEqual(["10,5 km", "8.123"]);
});

it("writes a time in hours and minutes, and never sixty minutes", () => {
  expect([45, 60, 419.6, 0].map(timeText)).toEqual(["45 min", "1 h", "7 h", "0 min"]);
});

it("has a name for everything PM makes one word of, and the service's own for the rest", () => {
  const list = healthRs.slice(
    healthRs.indexOf("pub fn activity("),
    healthRs.indexOf("#[cfg(test)]\nmod tests"),
  );
  const words = Array.from(list.matchAll(/=>\s*\{?\s*"([a-z_]+)"/g)).map((m) => m[1]);
  expect(words.length).toBeGreaterThan(20);
  for (const activity of words) {
    const plain = activity[0].toUpperCase() + activity.slice(1).replace(/_/g, " ");
    // Where the two are the same, PM has simply chosen the same word.
    const same = [
      "treadmill",
      "hiit",
      "rowing",
      "skiing",
      "snowboarding",
      "ice_skating",
      "meditation",
      "strength_training",
      "stair_climbing",
      "mountain_biking",
    ];
    if (!same.includes(activity)) expect(activityName({ activity }), activity).not.toBe(plain);
  }
  expect(activityName({ activity: "box_fitness" })).toBe("Box fitness");
  expect(activityName({ activity: "toString" })).toBe("ToString");
  expect(activityName({ activity: "" })).toBe("Workout");
});
