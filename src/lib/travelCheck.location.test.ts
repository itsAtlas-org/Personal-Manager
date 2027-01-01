// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's location slice (travel-check spec §1.5, §1.6, §4.3): which remembered reads
// count (one clock, fresh, two of them ten minutes apart to confirm), when a confirming read is
// worth it, the fusion table's rows that involve the location, and the line Settings shows. Every
// instant is fixed; "today" in Settings is the machine's own day, so those cases use local noons.

import { describe, expect, it } from "vitest";
import { formatClock } from "./format";
import {
  canCheckLocationAgain,
  CONFIRM_GAP_MINUTES,
  fuseTravel,
  LOCATION_FAULT_TEXT,
  LOCATION_FRESH_HOURS,
  LOCATION_OLDER_HOURS,
  locationEvidence,
  locationStatusText,
  needsConfirm,
  readAge,
  readAtSea,
  usableRead,
  type FlightState,
} from "./travelCheck";
import type { LocationFault, LocationReading, LocationState } from "./types";

const NOW = new Date("2026-11-30T12:00:00Z");
const M = 60_000;
const H = 60 * M;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const read = (zones: string[], at: string): LocationReading => ({ zones, at });
const state = (...reads: LocationReading[]): LocationState => ({
  reads,
  status: "ok",
  checked_at: reads[0]?.at ?? null,
});

describe("usableRead (one clock)", () => {
  it("takes a read whose zones all keep one clock", () => {
    expect(usableRead(read(["Europe/Paris"], ago(0)))).toBe(true);
    expect(usableRead(read(["Europe/Paris", "Europe/Brussels"], ago(0)))).toBe(true);
  });

  it("refuses a border read, an empty one and an unreadable time", () => {
    expect(usableRead(read(["Europe/Paris", "Europe/London"], ago(0)))).toBe(false);
    // Reykjavik and London read the same in winter, but London changes its clocks in March.
    expect(usableRead(read(["Atlantic/Reykjavik", "Europe/London"], ago(0)))).toBe(false);
    expect(usableRead(read([], ago(0)))).toBe(false);
    expect(usableRead(read(["Europe/Paris"], "yesterday"))).toBe(false);
  });

  it("refuses a read at sea, whose fix has only a nautical zone", () => {
    expect(readAtSea(read(["Etc/GMT+3"], ago(0)))).toBe(true);
    expect(usableRead(read(["Etc/GMT+3"], ago(0)))).toBe(false);
    expect(readAtSea(read(["Europe/Paris", "Etc/GMT"], ago(0)))).toBe(false);
  });
});

describe("locationEvidence", () => {
  it("is nothing without reads", () => {
    expect(locationEvidence(null, NOW)).toBeNull();
    expect(locationEvidence(state(), NOW)).toBeNull();
  });

  it("supports with one fresh read", () => {
    expect(locationEvidence(state(read(["Europe/Paris"], ago(5 * M))), NOW)).toEqual({
      supporting: "Europe/Paris",
    });
  });

  it("confirms with two agreeing reads ten minutes apart, naming the newest's own zone", () => {
    expect(CONFIRM_GAP_MINUTES).toBe(10);
    const newer = read(["Europe/Paris", "Europe/Brussels"], ago(1 * M));
    expect(locationEvidence(state(newer, read(["Europe/Brussels"], ago(11 * M))), NOW)).toEqual({
      confirmed: "Europe/Paris",
    });
    // A minute short of the gap: one read's worth.
    expect(locationEvidence(state(newer, read(["Europe/Paris"], ago(10 * M))), NOW)).toEqual({
      supporting: "Europe/Paris",
    });
  });

  it("keeps the newest read fresh for 2 hours, and the older for 3", () => {
    expect(LOCATION_FRESH_HOURS).toBe(2);
    expect(LOCATION_OLDER_HOURS).toBe(3);
    const paris = (age: number) => read(["Europe/Paris"], ago(age));
    expect(locationEvidence(state(paris(2 * H)), NOW)).toEqual({ supporting: "Europe/Paris" });
    expect(locationEvidence(state(paris(2 * H + 1000)), NOW)).toBeNull();
    expect(locationEvidence(state(paris(H), paris(3 * H)), NOW)).toEqual({
      confirmed: "Europe/Paris",
    });
    expect(locationEvidence(state(paris(H), paris(3 * H + 1000)), NOW)).toEqual({
      supporting: "Europe/Paris",
    });
  });

  it("only supports when the two reads keep different clocks", () => {
    expect(
      locationEvidence(
        state(read(["Europe/Paris"], ago(M)), read(["Europe/London"], ago(30 * M))),
        NOW,
      ),
    ).toEqual({ supporting: "Europe/Paris" });
  });

  it("counts a border read as missing: the usable reads behind it are what count", () => {
    // A newer border read (a ferry near Calais) doesn't hide the fresh Paris read before it.
    const newerBorder = read(["Europe/Paris", "Europe/London"], ago(M));
    expect(locationEvidence(state(newerBorder, read(["Europe/Paris"], ago(30 * M))), NOW)).toEqual({
      supporting: "Europe/Paris",
    });
    // An older border read, 30 minutes back and starting with the newest's own zone, confirms
    // nothing: it isn't one of the two usable reads.
    const olderBorder = read(["Europe/Paris", "Europe/London"], ago(31 * M));
    expect(locationEvidence(state(read(["Europe/Paris"], ago(M)), olderBorder), NOW)).toEqual({
      supporting: "Europe/Paris",
    });
    // Nothing usable at all: nothing.
    expect(locationEvidence(state(newerBorder), NOW)).toBeNull();
  });

  it("counts a read at sea as missing too", () => {
    expect(locationEvidence(state(read(["Etc/GMT+3"], ago(M))), NOW)).toBeNull();
    expect(
      locationEvidence(
        state(read(["Etc/GMT+3"], ago(M)), read(["Europe/Paris"], ago(30 * M))),
        NOW,
      ),
    ).toEqual({ supporting: "Europe/Paris" });
  });

  it("counts a read stamped in the future (the clock was set back) as stale", () => {
    expect(locationEvidence(state(read(["Europe/Paris"], ago(-M))), NOW)).toBeNull();
    // Its age is no age at all, whichever of the two reads it is (Rust's own rule).
    expect(readAge(read(["Europe/Paris"], ago(-M)), NOW)).toBeNull();
    expect(readAge(read(["Europe/Paris"], ago(M)), NOW)).toBe(M);
  });
});

// Spec 1.6's table, the rows with a location, from the reads Rust would hand back.
describe("the fusion table's location rows", () => {
  const landed = (zone: string): FlightState => ({
    state: "landed",
    zone,
    at: ago(4 * H),
    legId: "leg",
    kind: "gmail",
    day: "today",
  });
  const none: FlightState = { state: "none" };
  const confirmedIn = (zone: string) => state(read([zone], ago(M)), read([zone], ago(20 * M)));
  const oneRead = (zone: string) => state(read([zone], ago(M)));
  const row = (device: string, flight: FlightState, loc: LocationState, hint = false) => {
    const f = fuseTravel({ device, flight, location: locationEvidence(loc, NOW), hint, now: NOW });
    return f && ([f.zone, [...f.sources].sort()] as [string, string[]]);
  };

  it.each([
    ["London", "Paris", "Paris, confirmed", ["Europe/Paris", ["flight", "location"]]],
    ["London", "Paris", "Paris, one read", ["Europe/Paris", ["flight", "location"]]],
    ["London", "none", "Paris, confirmed", ["Europe/Paris", ["location"]]],
    ["London", "none", "Paris, one read", null],
    ["London", "Paris", "London, confirmed", null],
    ["London", "Paris", "London, one read", ["Europe/Paris", ["flight"]]],
    ["Paris", "London", "Paris, confirmed", null],
    ["London", "Paris", "Madrid, confirmed", ["Europe/Madrid", ["location"]]],
  ] as const)("D %s, F %s, L %s", (d, f, l, want) => {
    const [city, kind] = l.split(", ");
    const zone = `Europe/${city}`;
    const loc = kind === "confirmed" ? confirmedIn(zone) : oneRead(zone);
    const flight = f === "none" ? none : landed(`Europe/${f}`);
    expect(row(`Europe/${d}`, flight, loc)).toEqual(want);
  });

  it("warns on one read with no flight when the hint carries it", () => {
    expect(row("Europe/London", none, oneRead("Europe/Paris"), true)).toEqual([
      "Europe/Paris",
      ["location"],
    ]);
  });
});

describe("needsConfirm", () => {
  const base = { device: "Europe/London", hint: false, now: NOW };
  const paris = state(read(["Europe/Paris"], ago(M)));
  const landed = (zone: string): FlightState => ({
    state: "landed",
    zone,
    at: ago(4 * H),
    legId: "leg",
    kind: "gmail",
    day: "today",
  });

  it("asks when confirming the newest read would start the line", () => {
    expect(needsConfirm({ ...base, flight: { state: "none" }, state: paris })).toBe(true);
  });

  it("asks when a lone read disagrees with the flight (it may yet cancel it)", () => {
    const london = state(read(["Europe/London"], ago(M)));
    expect(needsConfirm({ ...base, flight: landed("Europe/Paris"), state: london })).toBe(true);
  });

  it("asks when the line rests on the lone read alone (the hint let it warn)", () => {
    // Spec 1.6: "a confirming read is scheduled (with hint H: warn)".
    expect(needsConfirm({ ...base, hint: true, flight: { state: "none" }, state: paris })).toBe(
      true,
    );
  });

  it("doesn't ask when confirming changes nothing", () => {
    // The read supports the flight: confirmed or not, the line warns Paris from both.
    expect(needsConfirm({ ...base, flight: landed("Europe/Paris"), state: paris })).toBe(false);
    // The read says this computer's own zone.
    const home = state(read(["Europe/London"], ago(M)));
    expect(needsConfirm({ ...base, flight: { state: "none" }, state: home })).toBe(false);
  });

  it("doesn't ask once confirmed, with nothing fresh, or in the air", () => {
    const confirmed = state(read(["Europe/Paris"], ago(M)), read(["Europe/Paris"], ago(20 * M)));
    expect(needsConfirm({ ...base, flight: { state: "none" }, state: confirmed })).toBe(false);
    const stale = state(read(["Europe/Paris"], ago(3 * H)));
    expect(needsConfirm({ ...base, flight: { state: "none" }, state: stale })).toBe(false);
    const inAir: FlightState = {
      state: "in_air",
      leg: {
        id: "leg",
        from_zone: "Europe/London",
        to_zone: "Europe/Paris",
        depart: ago(H),
        arrive: ago(-H),
        kind: "gmail",
      },
    };
    expect(needsConfirm({ ...base, flight: inAir, state: paris })).toBe(false);
    expect(needsConfirm({ ...base, flight: { state: "connecting" }, state: paris })).toBe(false);
  });
});

describe("locationStatusText (Settings' line)", () => {
  // Local noons, so "today" and "yesterday" are the same days in every zone the tests run in.
  const noon = new Date(2026, 10, 30, 12, 0);
  const checked = (at: Date, zones = ["Europe/Paris"], status: LocationState["status"] = "ok") => ({
    reads: [read(zones, at.toISOString())],
    status,
    checked_at: at.toISOString(),
  });

  it("says nothing with the switch off or the computer not opted in", () => {
    expect(locationStatusText(false, checked(noon), noon)).toBeNull();
    expect(
      locationStatusText(true, { reads: [], status: "not_opted_in", checked_at: null }, noon),
    ).toBeNull();
  });

  it("says not checked yet before the first answer", () => {
    expect(locationStatusText(true, null, noon)).toBe("Not checked yet");
    expect(locationStatusText(true, { reads: [], status: "ok", checked_at: null }, noon)).toBe(
      "Not checked yet",
    );
  });

  it("names the city and the time, with the date when it wasn't today", () => {
    const earlier = new Date(2026, 10, 30, 11, 5);
    expect(locationStatusText(true, checked(earlier), noon)).toBe(
      `Last checked ${formatClock(earlier)}: Paris`,
    );
    const yesterday = new Date(2026, 10, 29, 18, 40);
    expect(locationStatusText(true, checked(yesterday), noon)).toBe(
      `Last checked 29-11-2026 ${formatClock(yesterday)}: Paris`,
    );
  });

  it("says at sea for a fix with only a nautical zone", () => {
    const earlier = new Date(2026, 10, 30, 11, 5);
    expect(locationStatusText(true, checked(earlier, ["Etc/GMT+3"]), noon)).toBe(
      `Last checked ${formatClock(earlier)}: at sea`,
    );
  });

  it("says near a time zone border rather than one city, for a read with two clocks", () => {
    const earlier = new Date(2026, 10, 30, 11, 5);
    expect(
      locationStatusText(true, checked(earlier, ["Europe/Paris", "Europe/London"]), noon),
    ).toBe(`Last checked ${formatClock(earlier)}: near a time zone border`);
  });

  it("says each fault in plain words", () => {
    const faults: [LocationFault, string][] = [
      ["off", "Location is off for PM in your system"],
      ["denied", "Your system has no location service PM may use"],
      ["unavailable", "Not available on this system yet"],
      ["not_installed", "Location needs the installed PM, not the AppImage or a development build"],
      ["timeout", "Your system’s location service didn’t answer"],
      [
        "no_fix",
        "Your system couldn’t tell where this computer is. It may not know the Wi-Fi networks around you",
      ],
      ["too_coarse", "Your system only found the rough area, too wide to tell a time zone by"],
    ];
    for (const [fault, words] of faults) {
      expect(LOCATION_FAULT_TEXT[fault]).toBe(words);
      expect(locationStatusText(true, checked(noon, ["Europe/Paris"], fault), noon)).toBe(words);
    }
    // Every fault has its words: none falls through to a blank line.
    expect(Object.keys(LOCATION_FAULT_TEXT).sort()).toEqual(faults.map(([f]) => f).sort());
  });

  it("offers Check again after a failure a second try can change", () => {
    for (const status of ["off", "denied", "timeout", "no_fix", "too_coarse"] as const) {
      expect(canCheckLocationAgain(status), status).toBe(true);
    }
    // No reader on this system or build, a read that worked, no opt-in, nothing asked yet: no button.
    for (const status of [
      "unavailable",
      "not_installed",
      "ok",
      "not_opted_in",
      undefined,
    ] as const) {
      expect(canCheckLocationAgain(status), String(status)).toBe(false);
    }
  });
});
