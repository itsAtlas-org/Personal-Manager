// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contract of the person's health held to its examples: tests/health-data-fixtures.json says what the call takes,
// answers and refuses, and the mod kit's reader (src/kit/healthData.ts) must agree with it. PM's Rust side reads the
// same file (src-tauri/src/mods/api/health_tests.rs). It lives here and not in src/kit for the reason
// mapDataContract.test.ts gives.

import { describe, expect, it } from "vitest";
import fixtures from "../../../tests/health-data-fixtures.json";
import {
  HEALTH_CALL,
  HEALTH_EVENT,
  HEALTH_PERMISSION,
  HealthAnswerError,
  MAX_HEALTH_DAYS,
  readHealthAnswer,
} from "../../kit/healthData";
import { MOD_EVENTS } from "./modBridge";

const { accepted, refused } = fixtures.calls["health.read"].replies;

describe("the examples of the person's health", () => {
  it("name the one call and the one event, each under the permission", () => {
    expect(Object.keys(fixtures.calls)).toEqual(Object.values(HEALTH_CALL));
    expect(Object.keys(fixtures.events)).toEqual(Object.values(HEALTH_EVENT));
    expect(MOD_EVENTS).toContain(HEALTH_EVENT.changed);
    expect(fixtures.calls["health.read"].permission).toBe(HEALTH_PERMISSION);
    expect(fixtures.events["health.changed"].permission).toBe(HEALTH_PERMISSION);
    expect(fixtures.limits).toEqual({ days: MAX_HEALTH_DAYS });
  });

  it("are what the kit's reader accepts, field for field, less what a later PM adds", () => {
    expect(accepted).toHaveLength(2);
    for (const example of accepted) {
      expect(readHealthAnswer(example)).toEqual(example);
      const later = {
        ...example,
        more: 1,
        sources: [...example.sources, "a later one"],
        days: example.days.map((d) => ({ ...d, figures: { ...d.figures, mood: "fine" } })),
      };
      expect(readHealthAnswer(later)).toEqual(example);
    }
  });

  it("are refused where they should be, without repeating the answer", () => {
    for (const { why, reply } of refused) {
      expect(() => readHealthAnswer(reply), why).toThrow(HealthAnswerError);
      expect(() => readHealthAnswer(reply), why).not.toThrow(/8123|May|meal/);
    }
  });
});
