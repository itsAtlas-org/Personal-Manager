// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a trip may be two, and what goes with which part when it is split.

import { describe, expect, it } from "vitest";
import { asDraft, at, flight, stay, trip } from "../testing";
import { joined, reasons, splitAt, withJoin, withSplit } from "./cut";
import type { FoundTrip } from "./types";
import { joinTrips, splitTrip } from "./whole";

const place = (town: string, country: string, from: string, to: string) =>
  asDraft(stay({ town, country, from, to }));
const fly = (day: string, from: string, to: string) =>
  asDraft(flight({ day, from: at(from), to: at(to) }));

const lisbon = place("Lisbon", "PT", "2026-03-03", "2026-03-06");
const porto = place("Porto", "PT", "2026-03-06", "2026-03-08");
const paris = place("Paris", "FR", "2026-03-08", "2026-03-12");
const there = fly("2026-03-03", "LHR", "LIS");
const on = fly("2026-03-08", "LIS", "CDG");
const back = fly("2026-03-12", "CDG", "LHR");
const long: FoundTrip = {
  ...{ from: "2026-03-03", to: "2026-03-12" },
  ...{ stays: [lisbon, porto, paris], journeys: [there, on, back] },
};

describe("where a trip may be two", () => {
  it("is where a flight led to another country, and not at the next town", () => {
    expect(reasons(long)).toEqual([null, null, "country"]);
  });

  it("isn't a country they drove to, or had been in already", () => {
    expect(reasons({ ...long, journeys: [there, { ...on, by: "train" }, back] })).toEqual([
      ...[null, null, null],
    ]);
    const again = { ...lisbon, from: "2026-03-12", to: "2026-03-14" };
    const home = fly("2026-03-12", "CDG", "LIS");
    expect(
      reasons({ ...long, stays: [...long.stays, again], journeys: [there, on, home] })[3],
    ).toBeNull();
  });

  it("is where somebody stayed for three weeks", () => {
    const stays = [lisbon, { ...porto, to: "2026-03-27" }];
    expect(reasons({ ...long, journeys: [], stays })).toEqual([null, "long"]);
  });
});

describe("splitting", () => {
  it("gives the way there to the second part, and joining them again undoes it", () => {
    const [one, other] = splitAt(long, 2);
    expect(one).toEqual({
      ...{ from: "2026-03-03", to: "2026-03-08" },
      ...{ stays: [lisbon, porto], journeys: [there] },
    });
    expect(other).toEqual({
      ...{ from: "2026-03-08", to: "2026-03-12" },
      ...{ stays: [paris], journeys: [on, back] },
    });
    expect(joined(other, one)).toEqual(long);
  });

  it("cuts a list's trip at several places, and joins one with the one before it", () => {
    const old: FoundTrip = { from: "2025-01-01", to: "2025-01-04", stays: [paris], journeys: [] };
    const { trips, made } = withSplit([long, old], long, [1, 2]);
    expect(made.map(({ stays }) => stays.map(({ town }) => town))).toEqual([
      ...[["Paris"], ["Porto"], ["Lisbon"]],
    ]);
    expect(trips).toEqual([...made, old]);
    const back = withJoin(trips, made[1]);
    expect(back?.trips).toHaveLength(3);
    expect(back?.made.stays.map(({ town }) => town)).toEqual(["Lisbon", "Porto"]);
    expect(withJoin(trips, old)).toBeNull();
  });
});

describe("a trip that is written down", () => {
  const whole = trip({
    ...{ name: "Spring", from: "2026-03-03", to: "2026-03-12", kind: "city", people: 2 },
    stays: [stay({ id: "s2", ...paris }), stay({ id: "s1", ...lisbon, to: "2026-03-08" })],
    journeys: [flight({ id: "j1", ...there }), flight({ id: "j2", ...on })],
    note: "Good.",
    budget: { amount: 50000, currency: "EUR" },
    diary: [
      { day: "2026-03-04", text: "Sun." },
      { day: "2026-03-09", text: "Rain." },
    ],
  });

  it("is split with its journeys and diary, and everything else stays with the first", () => {
    const [one, other] = splitTrip(whole, "s2", () => "t2") ?? [];
    expect(one).toMatchObject({ id: "t1", name: "Spring", to: "2026-03-08", note: "Good." });
    expect(one?.diary.map(({ text }) => text)).toEqual(["Sun."]);
    expect(one?.budget).toEqual(whole.budget);
    expect(other).toMatchObject({ id: "t2", name: "", kind: "city", people: 2, note: "" });
    expect(other).toMatchObject({ from: "2026-03-08", to: "2026-03-12", budget: null });
    expect(other?.journeys.map(({ id }) => id)).toEqual(["j2"]);
    expect(other?.diary.map(({ text }) => text)).toEqual(["Rain."]);
    expect(splitTrip(whole, "s1", () => "t2")).toBeNull();
  });

  const next = trip({
    ...{ id: "t2", name: "Paris", from: "2026-03-12", to: "2026-03-14", note: "Better." },
    budget: { amount: 10000, currency: "EUR" },
    diary: [{ day: "2026-03-12", text: "Museums." }],
  });

  it("is joined with another, and nothing of either is lost", () => {
    const diary = [{ day: "2026-03-12", text: "Packed." }];
    const both = joinTrips(next, { ...whole, diary });
    expect(both).toMatchObject({
      ...{ id: "t1", name: "Spring + Paris", from: "2026-03-03", to: "2026-03-14" },
      ...{ note: "Good.\n\nBetter.", people: 2, budget: { amount: 60000, currency: "EUR" } },
      diary: [{ day: "2026-03-12", text: "Packed.\n\nMuseums." }],
    });
  });

  it("isn't joined when a budget would be wrong, or a note too long", () => {
    const budget = { amount: 1, currency: "USD" };
    expect(joinTrips(whole, { ...next, budget })).toMatch(/two currencies/);
    const note = "x".repeat(6000);
    expect(joinTrips({ ...whole, note }, { ...next, note: `${note}y` })).toMatch(/^Together/);
  });
});
