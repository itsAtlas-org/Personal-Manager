// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contract of the person's trips held to its examples: tests/trip-data-fixtures.json says what the two calls take,
// answer and refuse, and the mod kit's reader (src/kit/tripData.ts) must agree with it. PM's Rust side reads the same
// file (src-tauri/src/mods/api/trip_tests.rs). It lives here and not in src/kit for the reason mapDataContract.test.ts
// gives.

import { describe, expect, it } from "vitest";
import fixtures from "../../../tests/trip-data-fixtures.json";
import {
  readTripsAnswer,
  TRIP_CALL,
  TRIP_LIMITS,
  TRIPS_READ_PERMISSION,
  TRIPS_SHARE_PERMISSION,
  TripsAnswerError,
} from "../../kit/tripData";

const { accepted, refused } = fixtures.calls["trips.read"].replies;

describe("the examples of the person's trips", () => {
  it("name the two calls, each under its permission, and the limits", () => {
    expect(Object.keys(fixtures.calls)).toEqual(Object.values(TRIP_CALL));
    expect(fixtures.calls["trips.set"].permission).toBe(TRIPS_SHARE_PERMISSION);
    expect(fixtures.calls["trips.read"].permission).toBe(TRIPS_READ_PERMISSION);
    expect(fixtures.limits).toEqual(TRIP_LIMITS);
  });

  it("are what the kit's reader accepts, field for field, less what a later PM adds", () => {
    for (const example of accepted) {
      expect(readTripsAnswer(example)).toEqual(example.left);
      const later = { more: 1, left: example.left.map((one) => ({ ...one, more: 1 })) };
      expect(readTripsAnswer(later)).toEqual(example.left);
    }
  });

  it("are refused where they should be, without repeating the answer", () => {
    for (const { why, reply } of refused) {
      expect(() => readTripsAnswer(reply), why).toThrow(TripsAnswerError);
      expect(() => readTripsAnswer(reply), why).not.toThrow(/Lisbon|March/);
    }
  });
});
