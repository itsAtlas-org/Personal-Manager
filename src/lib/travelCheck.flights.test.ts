// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's flight slice (travel-check spec §1.4, §1.6, §2.1, §2.4): where the calendar's
// flights say you should be (in the air, between legs, landed, superseded, silenced), how that
// fuses with this computer's zone and (later) its location, the line's words, and putting it away.
// Every instant is fixed, so nothing depends on today's date or the machine's zone; clock times are
// built with `formatClock`, so a 12-hour locale reads the same as a 24-hour one.

import { beforeEach, describe, expect, it } from "vitest";
import { formatClock } from "./format";
import {
  addNotThere,
  arrivalDay,
  CONNECTION_HOURS,
  FLIGHT_EVIDENCE_HOURS,
  fuseTravel,
  gapText,
  LANDING_GRACE_HOURS,
  legKey,
  NOT_NOW_HOURS,
  NOT_THERE_MAX,
  offsetDifference,
  readNotThere,
  readTravelDismissed,
  TRAVEL_DISMISSED_KEY,
  TRAVEL_NOT_THERE_KEY,
  travelDismissed,
  travelDismissKey,
  travelNoticeText,
  travelSourcesText,
  wallClockText,
  whereYouShouldBe,
  writeTravelDismissed,
  type FlightState,
  type LocationEvidence,
  type TravelFinding,
} from "./travelCheck";
import type { FlightLeg } from "./types";

const H = 3_600_000;
const at = (iso: string) => new Date(iso);
const plus = (iso: string, hours: number) => new Date(Date.parse(iso) + hours * H);
/** A clock time as the locale writes it, as the line does. */
const clock = (h: number, m: number) => formatClock(new Date(2000, 0, 15, h, m));

/** London to Paris, landing 09:20 UTC (10:20 in Paris) on 27-11-2026. */
const PARIS: FlightLeg = {
  id: "gcal:me@x.com:me@x.com:f1",
  from_zone: "Europe/London",
  to_zone: "Europe/Paris",
  depart: "2026-11-27T08:00:00Z",
  arrive: "2026-11-27T09:20:00Z",
  kind: "gmail",
};

const leg = (id: string, from: string, to: string, depart: string, arrive: string): FlightLeg => ({
  id,
  from_zone: from,
  to_zone: to,
  depart,
  arrive,
  kind: "gmail",
});

beforeEach(() => localStorage.clear());

describe("whereYouShouldBe", () => {
  it("is nowhere with no legs, or before the first one leaves", () => {
    expect(whereYouShouldBe([], at("2026-11-27T12:00:00Z"))).toEqual({ state: "none" });
    expect(whereYouShouldBe([PARIS], at("2026-11-27T07:59:59Z"))).toEqual({ state: "none" });
  });

  it("is in the air from departure until two hours after the scheduled landing", () => {
    expect(LANDING_GRACE_HOURS).toBe(2);
    for (const t of [at(PARIS.depart), at(PARIS.arrive), plus(PARIS.arrive, 2 - 1 / 3600)]) {
      expect(whereYouShouldBe([PARIS], t)).toEqual({ state: "in_air", leg: PARIS });
    }
    expect(whereYouShouldBe([PARIS], plus(PARIS.arrive, 2)).state).toBe("landed");
  });

  it("has landed in the arrival zone after the grace, saying when and which leg", () => {
    expect(whereYouShouldBe([PARIS], at("2026-11-27T12:00:00Z"))).toEqual({
      state: "landed",
      zone: "Europe/Paris",
      at: PARIS.arrive,
      legId: PARIS.id,
      kind: "gmail",
      day: "today",
    });
  });

  it("stops being evidence 48 hours after landing", () => {
    expect(FLIGHT_EVIDENCE_HOURS).toBe(48);
    expect(whereYouShouldBe([PARIS], plus(PARIS.arrive, 48 - 1 / 3600)).state).toBe("landed");
    expect(whereYouShouldBe([PARIS], plus(PARIS.arrive, 48))).toEqual({ state: "none" });
  });

  it("is superseded by a later flight that has landed", () => {
    const home = leg(
      "back",
      "Europe/Paris",
      "Europe/London",
      "2026-11-28T18:00:00Z",
      "2026-11-28T19:20:00Z",
    );
    // Before the flight home leaves, Paris; it leaves more than 12 hours after landing, so no layover.
    expect(whereYouShouldBe([home, PARIS], at("2026-11-28T12:00:00Z"))).toMatchObject({
      state: "landed",
      zone: "Europe/Paris",
    });
    expect(whereYouShouldBe([home, PARIS], at("2026-11-28T18:30:00Z")).state).toBe("in_air");
    expect(whereYouShouldBe([home, PARIS], at("2026-11-28T22:00:00Z"))).toMatchObject({
      state: "landed",
      zone: "Europe/London",
      legId: "back",
    });
  });

  // London to Frankfurt, landing 10:00 UTC, then on to Paris.
  const toFrankfurt = leg(
    "fra",
    "Europe/London",
    "Europe/Berlin",
    "2026-11-27T08:30:00Z",
    "2026-11-27T10:00:00Z",
  );
  const onTo = (depart: string, arrive: string) =>
    leg("cdg", "Europe/Berlin", "Europe/Paris", depart, arrive);

  it("never judges a 90-minute layover: in the air, then landed at the end", () => {
    const next = onTo("2026-11-27T11:30:00Z", "2026-11-27T12:45:00Z");
    for (const t of ["2026-11-27T10:30:00Z", "2026-11-27T11:45:00Z", "2026-11-27T14:00:00Z"]) {
      expect(whereYouShouldBe([toFrankfurt, next], at(t)).state, t).toBe("in_air");
    }
    expect(whereYouShouldBe([toFrankfurt, next], at("2026-11-27T15:00:00Z"))).toMatchObject({
      state: "landed",
      legId: "cdg",
    });
  });

  it("is connecting while the next leg leaves within 12 hours of a landing", () => {
    expect(CONNECTION_HOURS).toBe(12);
    const next = onTo("2026-11-27T15:00:00Z", "2026-11-27T16:15:00Z");
    expect(whereYouShouldBe([toFrankfurt, next], at("2026-11-27T13:00:00Z"))).toEqual({
      state: "connecting",
    });
  });

  it("calls a 14-hour stop a stay: landed where it stopped, until the next leg leaves", () => {
    const next = onTo("2026-11-28T00:00:00Z", "2026-11-28T01:15:00Z");
    expect(whereYouShouldBe([toFrankfurt, next], at("2026-11-27T13:00:00Z"))).toMatchObject({
      state: "landed",
      zone: "Europe/Berlin",
      legId: "fra",
    });
    expect(whereYouShouldBe([toFrankfurt, next], at("2026-11-28T00:30:00Z")).state).toBe("in_air");
  });

  it("measures the 12 hours from the landing, up to 12 hours exactly", () => {
    // A 6-hour first leg landing at 10:00 UTC: from its departure the gap would be 6 hours longer.
    const long = leg(
      "jfk",
      "Europe/London",
      "America/New_York",
      "2026-11-27T04:00:00Z",
      "2026-11-27T10:00:00Z",
    );
    const after = (depart: string) =>
      leg("bos", "America/New_York", "America/Chicago", depart, "2026-11-28T00:00:00Z");
    const at13 = at("2026-11-27T13:00:00Z");
    expect(whereYouShouldBe([long, after("2026-11-27T22:00:00Z")], at13)).toEqual({
      state: "connecting",
    });
    expect(whereYouShouldBe([long, after("2026-11-27T22:01:00Z")], at13)).toMatchObject({
      state: "landed",
      zone: "America/New_York",
      legId: "jfk",
    });
  });

  it("ignores a silenced leg that is in the air", () => {
    expect(whereYouShouldBe([PARIS], at(PARIS.arrive), addNotThere(PARIS.id))).toEqual({
      state: "none",
    });
  });

  it("ignores a silenced leg entirely, so it can't make a layover either", () => {
    const silenced = addNotThere(PARIS.id);
    expect(whereYouShouldBe([PARIS], at("2026-11-27T12:00:00Z"), silenced)).toEqual({
      state: "none",
    });
    const next = onTo("2026-11-27T15:00:00Z", "2026-11-27T16:15:00Z");
    const notTheSecond = addNotThere(next.id);
    expect(
      whereYouShouldBe([toFrankfurt, next], at("2026-11-27T13:00:00Z"), notTheSecond),
    ).toMatchObject({ state: "landed", zone: "Europe/Berlin" });
  });

  it("says the day of a landing at midnight in the arrival zone, not in UTC", () => {
    // 00:00 in Tokyo on 28-11 is 15:00 UTC on 27-11.
    const tokyo = leg(
      "nrt",
      "Europe/London",
      "Asia/Tokyo",
      "2026-11-27T01:00:00Z",
      "2026-11-27T15:00:00Z",
    );
    const state = whereYouShouldBe([tokyo], at("2026-11-28T03:00:00Z"));
    expect(state).toMatchObject({ state: "landed", day: "today" });
    expect(
      travelNoticeText(
        fuseTravel({
          device: "Europe/London",
          flight: state,
          location: null,
          hint: false,
          now: at("2026-11-28T03:00:00Z"),
        })!,
        "Europe/London",
        at("2026-11-28T03:00:00Z"),
      ),
    ).toContain(`arriving in Tokyo at ${clock(0, 0)} Tokyo time, today.`);
  });

  it("says yesterday and earlier in the arrival zone", () => {
    expect(arrivalDay(at(PARIS.arrive), "Europe/Paris", at("2026-11-28T12:00:00Z"))).toBe(
      "yesterday",
    );
    expect(arrivalDay(at(PARIS.arrive), "Europe/Paris", at("2026-11-29T08:00:00Z"))).toBe("older");
    // 23:30 in Paris is still the landing's day there.
    expect(arrivalDay(at(PARIS.arrive), "Europe/Paris", at("2026-11-27T22:30:00Z"))).toBe("today");
    expect(arrivalDay(at(PARIS.arrive), "Europe/Paris", at("2026-11-27T23:30:00Z"))).toBe(
      "yesterday",
    );
  });
});

describe("fuseTravel (the table in spec 1.6)", () => {
  const now = at("2026-11-27T12:00:00Z");
  const flightTo = (zone: string): FlightState => ({
    state: "landed",
    zone,
    at: PARIS.arrive,
    legId: PARIS.id,
    kind: "gmail",
    day: "today",
  });
  const none: FlightState = { state: "none" };
  const fuse = (
    device: string | null,
    flight: FlightState,
    location: LocationEvidence | null,
    hint = false,
  ) => fuseTravel({ device, flight, location, hint, now });
  const zoneAndSources = (f: TravelFinding | null) => f && [f.zone, f.sources];

  it("warns Paris from a flight and a confirmed location, both sources", () => {
    expect(
      zoneAndSources(
        fuse("Europe/London", flightTo("Europe/Paris"), { confirmed: "Europe/Paris" }),
      ),
    ).toEqual(["Europe/Paris", ["location", "flight"]]);
  });

  it("warns Paris from a flight a lone read supports, both sources", () => {
    expect(
      zoneAndSources(
        fuse("Europe/London", flightTo("Europe/Paris"), { supporting: "Europe/Paris" }),
      ),
    ).toEqual(["Europe/Paris", ["flight", "location"]]);
  });

  it("warns Paris from the flight alone, with its landing and leg, when there is no location", () => {
    expect(fuse("Europe/London", flightTo("Europe/Paris"), null)).toEqual({
      zone: "Europe/Paris",
      sources: ["flight"],
      landed: { at: PARIS.arrive, day: "today", kind: "gmail" },
      legId: PARIS.id,
    });
    expect(fuse("Europe/London", flightTo("Europe/Paris"), {})?.sources).toEqual(["flight"]);
  });

  it("warns Paris from a confirmed location alone", () => {
    expect(zoneAndSources(fuse("Europe/London", none, { confirmed: "Europe/Paris" }))).toEqual([
      "Europe/Paris",
      ["location"],
    ]);
  });

  it("waits on a lone read with no flight, unless the hint carries it", () => {
    expect(fuse("Europe/London", none, { supporting: "Europe/Paris" })).toBeNull();
    expect(
      zoneAndSources(fuse("Europe/London", none, { supporting: "Europe/Paris" }, true)),
    ).toEqual(["Europe/Paris", ["location"]]);
    // The hint alone says nothing: it names no zone.
    expect(fuse("Europe/London", none, null, true)).toBeNull();
  });

  it("says nothing when a confirmed location puts you back on this computer's zone", () => {
    expect(
      fuse("Europe/London", flightTo("Europe/Paris"), { confirmed: "Europe/London" }),
    ).toBeNull();
  });

  it("keeps the flight's warning against a lone disagreeing read", () => {
    expect(
      zoneAndSources(
        fuse("Europe/London", flightTo("Europe/Paris"), { supporting: "Europe/London" }),
      ),
    ).toEqual(["Europe/Paris", ["flight"]]);
  });

  it("says nothing when this computer already agrees with the location", () => {
    expect(
      fuse("Europe/Paris", flightTo("Europe/London"), { confirmed: "Europe/Paris" }),
    ).toBeNull();
  });

  it("warns the measured zone over the flight's, naming only the location", () => {
    expect(
      zoneAndSources(
        fuse("Europe/London", flightTo("Europe/Paris"), { confirmed: "Europe/Madrid" }),
      ),
    ).toEqual(["Europe/Madrid", ["location"]]);
  });

  it("says nothing with no evidence, or with no zone of this computer's to compare", () => {
    expect(fuse("Europe/London", none, null)).toBeNull();
    expect(fuse(null, flightTo("Europe/Paris"), { confirmed: "Europe/Paris" })).toBeNull();
  });

  it("says nothing in the air or between legs, whatever the location says", () => {
    expect(
      fuse("Europe/London", { state: "in_air", leg: PARIS }, { confirmed: "Europe/Paris" }),
    ).toBeNull();
    expect(
      fuse("Europe/London", { state: "connecting" }, { confirmed: "Europe/Paris" }),
    ).toBeNull();
  });

  it("says nothing about a zone with this computer's clocks (Dublin for London)", () => {
    expect(fuse("Europe/London", flightTo("Europe/Dublin"), null)).toBeNull();
  });

  it("warns about a zone with the same offset now but other clock changes (step 4)", () => {
    // In January Reykjavik and London both read UTC; London moves its clocks in March.
    const winter = at("2026-01-15T12:00:00Z");
    const toIceland = (zone: string) =>
      fuseTravel({
        device: "Europe/London",
        flight: flightTo(zone),
        location: null,
        hint: false,
        now: winter,
      });
    expect(toIceland("Atlantic/Reykjavik")?.zone).toBe("Atlantic/Reykjavik");
    expect(toIceland("Europe/Dublin")).toBeNull();
  });
});

describe("gapText and offsetDifference", () => {
  it("writes a gap in days, hours and minutes", () => {
    expect(gapText(60)).toBe("1 hour");
    expect(gapText(330)).toBe("5 hours 30 minutes");
    expect(gapText(-45)).toBe("45 minutes");
    expect(gapText(1440)).toBe("1 day");
    expect(gapText(1560)).toBe("1 day 2 hours");
    expect(gapText(0)).toBe("0 minutes");
  });

  it("measures the gap at the instant, across the weeks the US and Europe change clocks apart", () => {
    // America moved its clocks on 08-03-2026, Europe on 29-03-2026.
    expect(offsetDifference("America/New_York", "Europe/London", at("2026-03-01T12:00:00Z"))).toBe(
      -300,
    );
    expect(offsetDifference("America/New_York", "Europe/London", at("2026-03-10T12:00:00Z"))).toBe(
      -240,
    );
    // Once both have moved, five hours again.
    expect(offsetDifference("America/New_York", "Europe/London", at("2026-03-30T12:00:00Z"))).toBe(
      -300,
    );
    expect(offsetDifference("Asia/Kolkata", "Europe/London", at("2026-01-15T12:00:00Z"))).toBe(330);
    expect(offsetDifference("Mars/Olympus_Mons", "Europe/London", at("2026-01-15T12:00:00Z"))).toBe(
      null,
    );
  });
});

describe("travelNoticeText", () => {
  const flightFinding = (zone: string, arrive: string, day: "today" | "yesterday" | "older") =>
    ({
      zone,
      sources: ["flight"],
      landed: { at: arrive, day, kind: "gmail" },
      legId: PARIS.id,
    }) satisfies TravelFinding;

  it("says what the calendar has, when, and how far behind this computer is", () => {
    expect(
      travelNoticeText(
        flightFinding("Europe/Paris", PARIS.arrive, "today"),
        "Europe/London",
        at("2026-11-27T12:00:00Z"),
      ),
    ).toBe(
      `Your calendar has a flight arriving in Paris at ${clock(10, 20)} Paris time, today. ` +
        "This computer is still on London time, 1 hour behind Paris. " +
        "Change it in your computer’s date and time settings.",
    );
  });

  it("says yesterday, or the date for older landings", () => {
    expect(
      travelNoticeText(
        flightFinding("Europe/Paris", PARIS.arrive, "yesterday"),
        "Europe/London",
        at("2026-11-28T12:00:00Z"),
      ),
    ).toContain(`at ${clock(10, 20)} Paris time, yesterday.`);
    expect(
      travelNoticeText(
        flightFinding("Europe/Paris", PARIS.arrive, "older"),
        "Europe/London",
        at("2026-11-29T08:00:00Z"),
      ),
    ).toContain(`at ${clock(10, 20)} Paris time, 27-11-2026.`);
  });

  it("says ahead of when this computer is ahead", () => {
    expect(
      travelNoticeText(
        flightFinding("America/New_York", "2026-11-27T17:00:00Z", "today"),
        "Europe/London",
        at("2026-11-27T20:00:00Z"),
      ),
    ).toContain("This computer is still on London time, 5 hours ahead of New York.");
  });

  it("calls a leg only its two zones made a trip, not a flight", () => {
    const train: TravelFinding = {
      ...flightFinding("Europe/Paris", PARIS.arrive, "today"),
      landed: { at: PARIS.arrive, day: "today", kind: "gmail_zones" },
    };
    expect(travelNoticeText(train, "Europe/London", at("2026-11-27T12:00:00Z"))).toMatch(
      /^Your calendar has a trip arriving in Paris/,
    );
    expect(travelSourcesText(train)).toBe("Seen from: a trip in your calendar");
  });

  it("says where you seem to be when the location is a source", () => {
    const located: TravelFinding = { zone: "Europe/Paris", sources: ["location"] };
    expect(travelNoticeText(located, "Europe/London", at("2026-11-27T12:00:00Z"))).toBe(
      "You seem to be in Paris, 1 hour ahead of this computer’s London time. " +
        "Change it in your computer’s date and time settings.",
    );
    expect(travelSourcesText(located)).toBe("Seen from: this computer’s location");
    expect(travelSourcesText({ ...located, sources: ["location", "flight"] })).toBe(
      "Seen from: this computer’s location, and a flight in your calendar",
    );
    expect(travelSourcesText(flightFinding("Europe/Paris", PARIS.arrive, "today"))).toBe(
      "Seen from: a flight in your calendar",
    );
  });

  it("says the clocks change on different dates when the offsets agree right now", () => {
    // Reykjavik and London both read UTC in January; London moves its clocks in March.
    const winter = at("2026-01-15T12:00:00Z");
    expect(
      travelNoticeText(
        { zone: "Atlantic/Reykjavik", sources: ["location"] },
        "Europe/London",
        winter,
      ),
    ).toBe(
      "You seem to be in Reykjavik. It has the same time as this computer’s London right now, " +
        "but its clocks change on different dates. Change it in your computer’s date and time settings.",
    );
    expect(
      travelNoticeText(
        flightFinding("Atlantic/Reykjavik", "2026-01-15T09:00:00Z", "today"),
        "Europe/London",
        winter,
      ),
    ).toBe(
      `Your calendar has a flight arriving in Reykjavik at ${clock(9, 0)} Reykjavik time, today. ` +
        "Reykjavik has the same time as this computer’s London right now, but its clocks change " +
        "on different dates. Change it in your computer’s date and time settings.",
    );
  });

  it("drops the time and the gap for a zone this webview can't read", () => {
    expect(
      travelNoticeText(
        flightFinding("Mars/Olympus_Mons", PARIS.arrive, "today"),
        "Europe/London",
        at("2026-11-27T12:00:00Z"),
      ),
    ).toBe(
      "Your calendar has a flight arriving in Olympus Mons. This computer is still on London time. " +
        "Change it in your computer’s date and time settings.",
    );
  });

  it("writes an instant in its own zone as DD-MM-YYYY and the locale's clock", () => {
    expect(wallClockText(PARIS.arrive, "Europe/Paris")).toEqual({
      date: "27-11-2026",
      time: clock(10, 20),
    });
    expect(wallClockText("2026-11-27T15:00:00Z", "Asia/Tokyo")).toEqual({
      date: "28-11-2026",
      time: clock(0, 0),
    });
    expect(wallClockText(PARIS.arrive, "Mars/Olympus_Mons")).toBeNull();
  });
});

describe("Not now (12 hours, per zones and leg)", () => {
  const finding: TravelFinding = {
    zone: "Europe/Paris",
    sources: ["flight"],
    landed: { at: PARIS.arrive, day: "today", kind: "gmail" },
    legId: PARIS.id,
  };
  const t0 = Date.parse("2026-11-27T12:00:00Z");

  it("puts the line away for 12 hours, then lets it back", () => {
    expect(NOT_NOW_HOURS).toBe(12);
    const key = travelDismissKey(finding, "Europe/London");
    writeTravelDismissed(key, t0);
    const stored = readTravelDismissed();
    expect(stored).toEqual({ key, until: t0 + 12 * H });
    expect(travelDismissed(stored, key, t0 + 12 * H - 1)).toBe(true);
    expect(travelDismissed(stored, key, t0 + 12 * H)).toBe(false);
  });

  it("lets it back at once when the zone, this computer's zone or the flight changes", () => {
    const key = travelDismissKey(finding, "Europe/London");
    const stored = writeTravelDismissed(key, t0);
    for (const other of [
      travelDismissKey({ ...finding, zone: "Europe/Madrid" }, "Europe/London"),
      travelDismissKey(finding, "Europe/Dublin"),
      travelDismissKey({ ...finding, legId: "gcal:me@x.com:me@x.com:f2" }, "Europe/London"),
    ]) {
      expect(other).not.toBe(key);
      expect(travelDismissed(stored, other, t0 + H)).toBe(false);
    }
  });

  it("keeps no address or calendar id, and reads junk as nothing", () => {
    writeTravelDismissed(travelDismissKey(finding, "Europe/London"), t0);
    expect(localStorage.getItem(TRAVEL_DISMISSED_KEY)).not.toMatch(/@|gcal/);
    for (const junk of ["{", "[]", '{"key":1,"until":2}', '{"key":"k","until":"x"}']) {
      localStorage.setItem(TRAVEL_DISMISSED_KEY, junk);
      expect(readTravelDismissed(), junk).toBeNull();
    }
  });
});

describe("Not on this flight (kept for good, the newest 50)", () => {
  it("keeps a hash of the leg, never its id", () => {
    addNotThere(PARIS.id);
    const raw = localStorage.getItem(TRAVEL_NOT_THERE_KEY) ?? "";
    expect(raw).not.toMatch(/@|gcal/);
    expect(readNotThere()).toEqual([legKey(PARIS.id)]);
    expect(legKey(PARIS.id)).toMatch(/^[0-9a-f]{16}$/);
    expect(legKey(PARIS.id)).toBe(legKey(PARIS.id));
    expect(legKey("gcal:me@x.com:me@x.com:f2")).not.toBe(legKey(PARIS.id));
  });

  it("drops the oldest past 50, and a repeat moves to the newest end", () => {
    for (let i = 0; i < NOT_THERE_MAX + 5; i++) addNotThere(`leg-${i}`);
    const kept = readNotThere();
    expect(kept).toHaveLength(NOT_THERE_MAX);
    // What is stored is capped too, not only what is read.
    expect(JSON.parse(localStorage.getItem(TRAVEL_NOT_THERE_KEY)!)).toHaveLength(NOT_THERE_MAX);
    expect(kept[0]).toBe(legKey("leg-5"));
    addNotThere("leg-5");
    expect(readNotThere()[NOT_THERE_MAX - 1]).toBe(legKey("leg-5"));
    expect(readNotThere()).toHaveLength(NOT_THERE_MAX);
  });

  it("reads junk as nothing", () => {
    localStorage.setItem(TRAVEL_NOT_THERE_KEY, '["not a hash", 3, "0123456789abcdef"]');
    expect(readNotThere()).toEqual(["0123456789abcdef"]);
    localStorage.setItem(TRAVEL_NOT_THERE_KEY, "{");
    expect(readNotThere()).toEqual([]);
  });
});
