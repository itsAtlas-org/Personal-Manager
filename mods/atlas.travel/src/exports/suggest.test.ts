// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Days kept, and the trips they add up to. All of it is invented.

import { describe, expect, it } from "vitest";
import type { Position } from "../places/world";
import { addDays } from "../trips/days";
import { flight as sample, trip } from "../testing";
import type { Flown, Moment } from "./moments";
import { byYear, merged, NOWHERE, readSeen, seenFrom, townsOnly, writeSeen } from "./seen";
import { proposeHomes, type Home } from "./homes";
import { nightsOf } from "./nights";
import { suggest } from "./suggest";

const ENGLAND: Home[] = [{ town: "London", country: "GB", from: "", to: "" }];
const only = (flights: readonly Flown[] = []) => ({ flights: [...flights] });

const LONDON: Position = [-0.12, 51.5];
const LISBON: Position = [-9.14, 38.71];
const PORTO: Position = [-8.61, 41.15];

let n = 0;
const moment = (day: string, at: Position): Moment => ({ day, at, key: String((n += 1)) });
const days = (from: string, count: number, at: Position): Moment[] =>
  Array.from({ length: count }, (_, i) => moment(addDays(from, i), at));
/** A photo at home in each month of 2026, before and after the trip. */
const atHome = Array.from({ length: 12 }, (_, i) =>
  moment(`2026-${String(i + 1).padStart(2, "0")}-01`, LONDON),
);

describe("the days that are kept", () => {
  it("have the town, and the spot only when it was asked for", () => {
    const one = [moment("2026-03-03", [-9.14003, 38.71004])];
    expect(seenFrom(one, false).get("2026-03-03")).toEqual([
      { town: "Lisbon", country: "PT", count: 1, at: null },
    ]);
    expect(seenFrom(one, true).get("2026-03-03")?.[0].at).toEqual([-9.14, 38.71]);
  });

  it("are the same after the same export again", () => {
    const seen = seenFrom([...days("2026-03-03", 3, LISBON), moment("2026-03-03", LISBON)], true);
    expect(merged(seen, seen)).toEqual(seen);
    expect(merged(NOWHERE, seen)).toEqual(seen);
  });

  it("get the exact spot from a later import, and lose it on request", () => {
    const towns = seenFrom(days("2026-03-03", 1, LISBON), false);
    const exact = seenFrom(days("2026-03-03", 1, LISBON), true);
    expect(merged(towns, exact)).toEqual(exact);
    expect(merged(exact, towns)).toEqual(exact);
    expect(townsOnly(exact)).toEqual(towns);
  });

  it("come back from storage as they went in, one value a year", () => {
    const seen = seenFrom([...days("2025-12-30", 4, LISBON), ...atHome], true);
    const years = byYear(seen);
    expect([...years.keys()].sort()).toEqual([2025, 2026]);
    for (const kept of years.values()) {
      const back = readSeen(JSON.parse(JSON.stringify(writeSeen(kept))));
      expect(back).toEqual({ kind: "ok", value: kept });
    }
  });

  it("are left alone when they can't be read", () => {
    for (const raw of [
      1,
      { v: 2, days: {} },
      { v: 1, days: { nope: [] } },
      { v: 1, days: { "2026-03-03": [["Lisbon", "XX", 1]] } },
    ]) {
      expect(readSeen(raw)).toEqual({ kind: "unreadable" });
    }
    expect(readSeen(null)).toEqual({ kind: "none" });
  });

  it("fit in one value, however many photos a year has", () => {
    const many: Moment[] = [];
    for (let day = "2026-01-01"; day <= "2026-12-31"; day = addDays(day, 1)) {
      for (let i = 0; i < 80; i += 1) many.push(moment(day, [-9.1 - i / 1000, 38.7123]));
    }
    const [kept] = [...byYear(seenFrom(many, true)).values()];
    expect(JSON.stringify(writeSeen(kept)).length).toBeLessThan(900_000);
  });

  it("have every town of a day, also when another one has more spots than are kept", () => {
    const day = "2026-06-14";
    const twice = Array.from({ length: 160 }, (_, i) =>
      moment(day, [-9.14 + Math.floor(i / 2) / 5000, 38.71]),
    );
    const spots = seenFrom([...twice, moment(day, PORTO)], true).get(day) ?? [];
    expect(spots).toHaveLength(50);
    expect(spots.map((s) => s.town)).toContain("Porto");
  });
});

describe("the trips they add up to", () => {
  const week = [...days("2026-06-10", 4, LISBON), ...days("2026-06-14", 3, PORTO)];
  const flight = {
    day: "2026-06-10",
    time: "07:45",
    from: [-0.45, 51.47] as Position,
    to: [-9.13, 38.77] as Position,
  };

  it("have the places in order, and the flights", () => {
    const back = { ...flight, day: "2026-06-17", time: "", from: PORTO, to: flight.from };
    const seen = seenFrom([...atHome, ...week], false);
    const ways = only([flight, { ...back, from: [-8.68, 41.24] }]);
    const [one, ...others] = suggest(seen, ways, [], ENGLAND).trips;
    expect(others).toEqual([]);
    expect(one).toMatchObject({ from: "2026-06-10", to: "2026-06-17" });
    expect(one.stays.map((s) => [s.town, s.from, s.to])).toEqual([
      ["Lisbon", "2026-06-10", "2026-06-14"],
      ["Porto", "2026-06-14", "2026-06-17"],
    ]);
    expect(one.journeys.map((j) => `${j.from.airport}-${j.to.airport} ${j.time}`)).toEqual([
      "LHR-LIS 07:45",
      "OPO-LHR ",
    ]);
  });

  it("begin and end at home, and are two when a long time lies between", () => {
    const seen = seenFrom([...atHome, ...week, ...days("2026-08-05", 3, PORTO)], false);
    expect(suggest(seen, only(), [], ENGLAND).trips.map((t) => [t.from, t.to])).toEqual([
      ["2026-08-05", "2026-08-07"],
      ["2026-06-10", "2026-06-16"],
    ]);
  });

  it("leave out a day out, and a trip that is written down already", () => {
    const out = seenFrom([...atHome, moment("2026-06-10", LISBON)], false);
    expect(suggest(out, only(), [], ENGLAND).trips).toEqual([]);
    const seen = seenFrom([...atHome, ...week], false);
    const known = trip({ from: "2026-06-12", to: "2026-06-13" });
    expect(suggest(seen, only(), [known], ENGLAND).trips).toEqual([]);
  });

  it("leave the flights of a trip that is written down without them to be ticked", () => {
    const seen = seenFrom([...atHome, ...week], false);
    const known = trip({ from: "2026-06-10", to: "2026-06-16" });
    expect(suggest(seen, only([flight]), [known], ENGLAND).flights.map((f) => f.day)).toEqual([
      "2026-06-10",
    ]);
    const full = { ...known, journeys: [sample({ day: "2026-06-10" })] };
    expect(suggest(seen, only([flight]), [full], ENGLAND).flights).toEqual([]);
  });

  it("know home by its months, not by a long holiday's many days", () => {
    const seen = seenFrom([...atHome, ...days("2026-06-05", 25, LISBON)], false);
    const homes = proposeHomes(nightsOf(seen), seen);
    expect(homes.map(({ town, from, to }) => [town, from, to])).toEqual([["London", "", ""]]);
    expect(suggest(seen, only(), [], homes).trips.map((t) => t.stays[0].town)).toEqual(["Lisbon"]);
  });
});
