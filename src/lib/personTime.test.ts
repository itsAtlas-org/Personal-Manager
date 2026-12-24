// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A person's clock against this one. Every instant is fixed and every zone named, so nothing here
// depends on the machine's time zone or the hour it runs.

import { describe, expect, it } from "vitest";
import { formatClock } from "./format";
import {
  differenceWords,
  minutesApart,
  shortDifference,
  theirZone,
  thereLine,
  timeThere,
} from "./personTime";
import type { ZoneHint } from "./types";

const hint = (over: Partial<ZoneHint>): ZoneHint => ({
  source: "home",
  detail_id: 1,
  zone: null,
  country: "",
  areas: [],
  ...over,
});

const JANUARY = new Date("2026-01-15T12:00:00Z");
const JULY = new Date("2026-07-15T12:00:00Z");

const zoneOf = (country: string, areas: string[] = [], at = JULY) =>
  theirZone(hint({ country, areas }), at);

/** The clock as this computer writes a time of day. */
const clock = (h: number, m: number) => formatClock(new Date(2000, 0, 15, h, m));

const minutes = (theirs: string, mine: string, at: string) =>
  timeThere(theirs, mine, new Date(at))?.minutes;

describe("which zone a hint comes to", () => {
  it("takes the pin's zone first, and falls back when this computer doesn't know it", () => {
    expect(theirZone(hint({ zone: "Asia/Kathmandu", country: "US" }), JULY)).toBe("Asia/Kathmandu");
    expect(theirZone(hint({ zone: "Nowhere/Unknown", country: "JP" }), JULY)).toBe("Asia/Tokyo");
  });

  it("takes a country with one clock", () => {
    expect(zoneOf("JP")).toBe("Asia/Tokyo");
    expect(zoneOf("GB", ["Leeds"])).toBe("Europe/London");
    expect(zoneOf("IN")).toMatch(/^Asia\/(Kolkata|Calcutta)$/);
  });

  it("says nothing for a country with several, until a state or a town settles it", () => {
    expect(zoneOf("US")).toBeNull();
    expect(zoneOf("US", ["Springfield"])).toBeNull();
    expect(zoneOf("US", ["Springfield", "Illinois"])).toBe("America/Chicago");
    expect(zoneOf("US", ["Springfield", "IL"])).toBe("America/Chicago");
    expect(zoneOf("US", ["Washington", "DC"])).toBe("America/New_York");
    expect(zoneOf("US", ["New York"])).toBe("America/New_York");
    expect(zoneOf("CA", ["Calgary", "AB"])).toBe("America/Edmonton");
    expect(zoneOf("CA", ["Montréal", "Québec"])).toBe("America/Toronto");
    expect(zoneOf("CA", ["St. John's"])).toBe("America/St_Johns");
    expect(zoneOf("AU", ["Sydney NSW"])).toBe("Australia/Sydney");
    expect(zoneOf("AU", ["Perth"])).toBe("Australia/Perth");
    expect(zoneOf("AU", ["Broken Hill", "NSW"])).toBe("Australia/Broken_Hill");
    expect(zoneOf("BR", ["Manaus"])).toBe("America/Manaus");
    expect(zoneOf("BR", ["Curitiba"])).toBeNull();
  });

  it("leaves a split state too wide unless the town is one of its time zones", () => {
    expect(zoneOf("US", ["Miami", "Florida"])).toBeNull();
    expect(zoneOf("US", ["Houston", "TX"])).toBeNull();
    expect(zoneOf("US", ["Indianapolis", "IN"])).toBe("America/Indiana/Indianapolis");
    expect(zoneOf("US", ["Louisville", "Kentucky"])).toBe("America/Kentucky/Louisville");
  });

  it("knows the main clock of a country whose others are far away", () => {
    expect(zoneOf("ES", ["Valencia"])).toBe("Europe/Madrid");
    expect(zoneOf("ES", ["Las Palmas de Gran Canaria"])).toBe("Atlantic/Canary");
    expect(zoneOf("PT", ["Coimbra"])).toBe("Europe/Lisbon");
    expect(zoneOf("PT", ["Ponta Delgada", "Azores"])).toBe("Atlantic/Azores");
    expect(zoneOf("NZ", ["Wellington"])).toBe("Pacific/Auckland");
    expect(zoneOf("CN", ["Chengdu"])).toBe("Asia/Shanghai");
  });

  it("doesn't give the far islands their mainland's clock", () => {
    expect(zoneOf("PT", ["Ponta Delgada"])).toBe("Atlantic/Azores");
    expect(zoneOf("PT", ["Angra do Heroísmo"])).toBe("Atlantic/Azores");
    expect(zoneOf("PT", ["Açores"])).toBe("Atlantic/Azores");
    expect(zoneOf("NZ", ["Waitangi", "Chatham Islands"])).toBe("Pacific/Chatham");
  });

  it("takes Washington for neither the capital nor the state", () => {
    expect(zoneOf("US", ["Washington"])).toBeNull();
    expect(zoneOf("US", ["Seattle", "Washington"])).toBe("America/Los_Angeles");
    expect(zoneOf("US", ["Washington", "D.C."])).toBe("America/New_York");
  });

  it("won't take a better-known name or an everyday word for a far-off zone", () => {
    for (const word of ["Córdoba", "Mérida", "San Juan", "Santarém", "Davis", "Christmas"]) {
      expect(zoneOf("", [word]), word).toBeNull();
    }
    // With the country beside it the same town answers.
    expect(zoneOf("MX", ["Mérida"])).toBe("America/Merida");
    expect(zoneOf("US", ["Vincennes"])).toBe("America/Indiana/Vincennes");
    // A second spelling of one zone is one clock.
    expect(zoneOf("", ["Indianapolis"])).toMatch(/Indianapolis$/);
  });

  it("matches a lone town with no country, and never guesses among more words", () => {
    expect(zoneOf("", ["Lisbon"])).toBe("Europe/Lisbon");
    expect(zoneOf("", ["Paris", "Texas"])).toBeNull();
    expect(zoneOf("", ["my mum's"])).toBeNull();
    expect(zoneOf("", [])).toBeNull();
    expect(zoneOf("ZZ")).toBeNull();
  });
});

describe("the difference", () => {
  it("follows each place's own clock changes, weeks apart", () => {
    const ny = (at: string) => minutes("Europe/London", "America/New_York", at);
    // New York has changed, London has not: four hours, not five.
    expect(ny("2026-03-07T12:00:00Z")).toBe(300);
    expect(ny("2026-03-10T12:00:00Z")).toBe(240);
    expect(ny("2026-03-31T12:00:00Z")).toBe(300);
    expect(ny("2026-10-27T12:00:00Z")).toBe(240);
    expect(ny("2026-11-03T12:00:00Z")).toBe(300);
    expect(minutes("Europe/London", "Europe/London", "2026-03-29T12:00:00Z")).toBe(0);
  });

  it("moves twice over where the other half of the world changes the other way", () => {
    const sydney = (at: string) => minutes("Australia/Sydney", "Europe/London", at);
    expect(sydney("2026-01-15T12:00:00Z")).toBe(660); // their summer
    expect(sydney("2026-04-01T12:00:00Z")).toBe(600); // London has gone forward
    expect(sydney("2026-04-07T12:00:00Z")).toBe(540); // Sydney has gone back
    expect(sydney("2026-10-06T12:00:00Z")).toBe(600); // Sydney has gone forward
    expect(sydney("2026-10-27T12:00:00Z")).toBe(660); // London has gone back
    // Queensland keeps no summer time, so a state settles what the country can't.
    expect(zoneOf("AU", ["Brisbane", "QLD"], JANUARY)).toBe("Australia/Brisbane");
    expect(zoneOf("AU", [], JANUARY)).toBeNull();
    expect(zoneOf("AU", [], JULY)).toBeNull();
    expect(minutesApart("Nowhere/Unknown", "UTC", JULY)).toBeNull();
  });

  it("handles half-hour and 45-minute zones", () => {
    expect(minutes("Asia/Kolkata", "Europe/London", JANUARY.toISOString())).toBe(330);
    expect(minutes("Asia/Kathmandu", "Europe/London", JANUARY.toISOString())).toBe(345);
    expect(minutes("America/St_Johns", "Europe/London", JANUARY.toISOString())).toBe(-210);
  });

  it("reads their time of day and whether it is another date there", () => {
    const at = new Date("2026-06-15T23:30:00Z");
    expect(timeThere("Asia/Tokyo", "UTC", at)).toEqual({
      minutes: 540,
      clock: clock(8, 30),
      days: 1,
    });
    expect(timeThere("America/New_York", "Asia/Tokyo", at)).toMatchObject({ days: -1 });
    // The far edges of the date line are 26 hours apart.
    const edge = new Date("2026-06-15T10:30:00Z");
    expect(timeThere("Pacific/Kiritimati", "Etc/GMT+12", edge)).toMatchObject({
      minutes: 26 * 60,
      days: 2,
    });
    expect(timeThere("Nowhere/Unknown", "UTC", at)).toBeNull();
  });

  it("is said in words, and short for the list", () => {
    expect(differenceWords(180)).toBe("3 hours ahead");
    expect(differenceWords(60)).toBe("1 hour ahead");
    expect(differenceWords(-270)).toBe("4 hours 30 minutes behind");
    expect(differenceWords(45)).toBe("45 minutes ahead");
    expect(differenceWords(0)).toBe("Same time as you");
    expect(shortDifference(180)).toBe("+3 h");
    expect(shortDifference(-270)).toBe("−4 h 30");
    expect(shortDifference(45)).toBe("+45 min");
    expect(shortDifference(345)).toBe("+5 h 45");
    const t = { minutes: 180, clock: "18:40", days: 0 };
    expect(thereLine(t)).toBe("3 hours ahead · 18:40 there");
    expect(thereLine({ ...t, days: 1 })).toBe("3 hours ahead · 18:40 there tomorrow");
    expect(thereLine({ ...t, days: -1 })).toBe("3 hours ahead · 18:40 there yesterday");
    expect(thereLine({ ...t, days: 2 })).toBe("3 hours ahead · 18:40 there the day after tomorrow");
  });
});
