// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every case names its zone, so none depends on the zone the tests run in.

import { describe, expect, it, vi } from "vitest";

import { resolveWallTime, sameZone, wallInstant, wallTimeOf, zonesAgree } from "./wallTime";

describe("zonesAgree", () => {
  it("gives the same answer whatever the hour it is asked (#1172 review n4)", () => {
    // Beirut and Athens keep the same clocks all year but for three hours on the two days their
    // clocks change: Beirut at its midnight (22:00 UTC the evening before), Athens at 01:00 UTC.
    // Sampled at the time of day it was asked, the answer flipped with the hour. A day apart each
    // time, so every hour is worked out afresh rather than read back for the day (verify N9).
    for (let hour = 0; hour < 24; hour++) {
      const at = new Date(Date.UTC(2026, 0, 1 + hour, hour, 30));
      expect(zonesAgree("Asia/Beirut", "Europe/Athens", at), `${hour}:30 UTC`).toBe(false);
      // Two names for one place agree at every hour too.
      expect(zonesAgree("Asia/Calcutta", "Asia/Kolkata", at), `${hour}:30 UTC`).toBe(true);
    }
  });

  it("works a pair out once a UTC day, whichever way round it is asked (verify N9)", () => {
    const reads = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      const early3March = new Date(Date.UTC(2027, 2, 3, 6));
      expect(zonesAgree("Europe/Kyiv", "Europe/Kiev", early3March)).toBe(true);
      // Two samples a day for a year, in each zone.
      const first = reads.mock.calls.length;
      expect(first).toBeGreaterThan(1000);
      // Later the same UTC day, the other way round: read back, not worked out.
      const late3March = new Date(Date.UTC(2027, 2, 3, 23));
      expect(zonesAgree("Europe/Kiev", "Europe/Kyiv", late3March)).toBe(true);
      expect(reads.mock.calls.length).toBe(first);
      // The next UTC day starts a new year of samples.
      const start4March = new Date(Date.UTC(2027, 2, 4, 0));
      expect(zonesAgree("Europe/Kyiv", "Europe/Kiev", start4March)).toBe(true);
      expect(reads.mock.calls.length).toBeGreaterThan(first);
    } finally {
      reads.mockRestore();
    }
  });
});

describe("sameZone (verify V1)", () => {
  it("is one place under either of its names", () => {
    expect(sameZone("Europe/Paris", "Europe/Paris")).toBe(true);
    expect(sameZone("Asia/Calcutta", "Asia/Kolkata")).toBe(true);
    expect(sameZone("Europe/Kyiv", "Europe/Kiev")).toBe(true);
    expect(sameZone("Etc/UTC", "UTC")).toBe(true);
  });

  it("tells neighbours on the same time apart", () => {
    // The same clocks all year (zonesAgree says so), but two places.
    expect(zonesAgree("Europe/Berlin", "Europe/Paris", new Date(Date.UTC(2026, 0, 15)))).toBe(true);
    expect(sameZone("Europe/Berlin", "Europe/Paris")).toBe(false);
    expect(sameZone("Africa/Abidjan", "UTC")).toBe(false);
  });

  it("goes by the name when Intl can't read a zone", () => {
    expect(sameZone("Mars/Olympus_Mons", "Mars/Olympus_Mons")).toBe(true);
    expect(sameZone("Mars/Olympus_Mons", "UTC")).toBe(false);
  });
});

describe("wallTime", () => {
  it("reads an instant in a named zone", () => {
    const at = new Date("2026-07-01T08:00:00Z");
    expect(wallTimeOf(at, "Europe/London")).toEqual({ date: "2026-07-01", time: "09:00" });
    expect(wallTimeOf(at, "America/New_York")).toEqual({ date: "2026-07-01", time: "04:00" });
    expect(wallTimeOf(at, "Asia/Kolkata")).toEqual({ date: "2026-07-01", time: "13:30" });
    // Across midnight, the date moves with the zone.
    expect(wallTimeOf(new Date("2026-07-01T23:30:00Z"), "Asia/Tokyo")).toEqual({
      date: "2026-07-02",
      time: "08:30",
    });
  });

  it("resolves an ordinary wall time to one instant", () => {
    expect(resolveWallTime("2026-07-01", "09:00", "Europe/London")).toEqual({
      kind: "ok",
      instant: new Date("2026-07-01T08:00:00Z"),
    });
    expect(wallInstant("2026-01-15", "09:00", "Europe/London")).toEqual(
      new Date("2026-01-15T09:00:00Z"),
    );
  });

  it("refuses a time the clocks skip", () => {
    // UK clocks go forward at 01:00 GMT on 29 March 2026: 01:00–01:59 never happens.
    expect(resolveWallTime("2026-03-29", "01:30", "Europe/London")).toEqual({ kind: "gap" });
    expect(wallInstant("2026-03-29", "01:30", "Europe/London")).toBeNull();
    // New York's skipped hour is 02:00–02:59 on 8 March 2026.
    expect(resolveWallTime("2026-03-08", "02:15", "America/New_York")).toEqual({ kind: "gap" });
  });

  it("gives both instants for a time the clocks pass twice, the first taken", () => {
    // UK clocks go back at 02:00 BST on 25 October 2026: 01:30 happens in BST, then again in GMT.
    expect(resolveWallTime("2026-10-25", "01:30", "Europe/London")).toEqual({
      kind: "ambiguous",
      instant: new Date("2026-10-25T00:30:00Z"),
      later: new Date("2026-10-25T01:30:00Z"),
    });
    expect(wallInstant("2026-10-25", "01:30", "Europe/London")).toEqual(
      new Date("2026-10-25T00:30:00Z"),
    );
    // Just outside the repeated hour, one instant again.
    expect(resolveWallTime("2026-10-25", "02:00", "Europe/London").kind).toBe("ok");
  });

  it("says what it couldn't read", () => {
    expect(resolveWallTime("2026-02-30", "09:00", "Europe/London")).toEqual({
      kind: "invalid",
      what: "date",
    });
    expect(resolveWallTime("2026-07-01", "24:00", "Europe/London")).toEqual({
      kind: "invalid",
      what: "time",
    });
    for (const zone of ["Mars/Olympus", ""]) {
      expect(resolveWallTime("2026-07-01", "09:00", zone)).toEqual({
        kind: "invalid",
        what: "zone",
      });
    }
  });
});
