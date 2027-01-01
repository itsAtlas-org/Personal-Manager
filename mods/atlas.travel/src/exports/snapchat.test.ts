// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every place and time is invented. The shapes are the ones guides describe, not a real export's.

import { describe, expect, it } from "vitest";
import { isSnapchatFile, snapchatPlaces } from "./snapchat";

const visits = (...all: unknown[]) => ({ "Frequent Locations": [], "Location History": all });
const memories = (...all: unknown[]) => ({ "Saved Media": all });

describe("Snapchat's places", () => {
  it("knows its two files, and not Google's", () => {
    expect(isSnapchatFile("json/location_history.json")).toBe(true);
    expect(isSnapchatFile("mydata~17/json/memories_history.json")).toBe(true);
    expect(isSnapchatFile("json/snap_history.json")).toBe(false);
    expect(isSnapchatFile("Takeout/location-history.json")).toBe(false);
  });

  it("reads a visit as a pair and as an object, with or without how sure it is", () => {
    const found = snapchatPlaces(
      visits(["2026/12/01 10:00:00 UTC", "38.71 ± 12.5, -9.14 ± 12.5"], {
        Time: "2026-12-02 10:00:00 UTC",
        "Latitude, Longitude": "41.15, -8.61",
      }),
    );
    expect(found?.moments.map(({ day, at }) => [day, at])).toEqual([
      ["2026-12-01", [-9.14, 38.71]],
      ["2026-12-02", [-8.61, 41.15]],
    ]);
  });

  it("reads a memory's date and place, and counts the ones without a place", () => {
    const found = snapchatPlaces(
      memories(
        { Date: "2022-05-01 10:00:00 UTC", Location: "Latitude, Longitude: 38.71, -9.14" },
        { Date: "2022-05-02 10:00:00 UTC", Location: "Latitude, Longitude: 0.0, 0.0" },
        { Date: "2022-05-03 10:00:00 UTC", Location: "" },
        { Date: "2022-05-04 10:00:00 UTC" },
      ),
    );
    expect(found?.memories).toBe(4);
    expect(found?.moments).toHaveLength(1);
  });

  it("takes the day on the clock there, not the one in UTC", () => {
    const found = snapchatPlaces(visits(["2026-12-01 20:00:00 UTC", "35.68, 139.69"]));
    expect(found?.moments[0].day).toBe("2026-12-02");
  });

  it("gives the same moment the same key every time, in a visit and in a memory", () => {
    const [time, place] = ["2026-12-01 10:00:00 UTC", "38.71, -9.14"];
    const visit = snapchatPlaces(visits([time.replace(/-/g, "/"), "38.71 ± 5.0, -9.14 ± 5.0"]));
    const memory = snapchatPlaces(memories({ Date: time, Location: place }));
    expect(visit?.moments[0].key).toBe(memory?.moments[0].key);
  });

  it("leaves out what is no time or no place", () => {
    const place = "38.71, -9.14";
    const found = snapchatPlaces(
      visits(
        ["2026-06-31 10:00:00 UTC", place],
        ["yesterday", place],
        ["2026-12-01 10:00:00 UTC", "98.71, -9.14"],
        ["2026-12-01 10:00:00 UTC", "Lisbon"],
        ["2026-12-01 10:00:00 UTC"],
        null,
        7,
      ),
    );
    expect(found?.moments).toEqual([]);
  });

  it("is null for any other file", () => {
    for (const raw of [null, [], "x", {}, { semanticSegments: [] }, { "Location History": {} }])
      expect(snapchatPlaces(raw)).toBeNull();
  });
});
