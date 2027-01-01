// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Homes, nights and the trips between them, from files as Google makes them. Every life in here is invented.

import { describe, expect, it } from "vitest";
import type { Position } from "../places/world";
import { addDays } from "../trips/days";
import { reasons } from "../trips/cut";
import { homesOn, proposeHomes, readHomes, writeHomes, type Home } from "./homes";
import { legsOf } from "./legs";
import { photoMoment, timeline, type Found, type Moment } from "./moments";
import { nightsOf } from "./nights";
import { seenFrom } from "./seen";
import { suggest } from "./suggest";

const LEEDS: Position = [-1.55, 53.8];
const MANCHESTER: Position = [-2.24, 53.48];
const HUDDERSFIELD: Position = [-1.78, 53.65];
const LIVERPOOL: Position = [-2.98, 53.41];
const MADRID: Position = [-3.7, 40.42];
const LISBON: Position = [-9.14, 38.72];
const PORTO: Position = [-8.61, 41.15];
const BANGKOK: Position = [100.52, 13.75];
const HANOI: Position = [105.85, 21.03];

const latLng = ([east, north]: Position) => ({ latLng: `${north}°, ${east}°` });
/** A time on the clock there, in half hours that are good enough for England and Asia alike. */
const at = (day: string, time: string, [east]: Position): string => {
  const hours = Math.round(east / 15);
  const offset = `${hours < 0 ? "-" : "+"}${String(Math.abs(hours)).padStart(2, "0")}:00`;
  return `${day}T${time}:00.000${offset}`;
};
const visit = (from: string, to: string, place: Position, [came, left] = ["18:00", "08:00"]) => ({
  startTime: at(from, came, place),
  endTime: at(to, left, place),
  visit: { topCandidate: { placeLocation: latLng(place) } },
});
const move = (
  type: string,
  day: string,
  [left, came]: [string, string],
  from: Position,
  to: Position,
) => ({
  startTime: at(day, left, from),
  endTime: at(day, came, to),
  activity: { start: latLng(from), end: latLng(to), topCandidate: { type } },
});
/** One night after the other at one place. */
const nights = (from: string, count: number, place: Position) =>
  Array.from({ length: count }, (_, n) => visit(addDays(from, n), addDays(from, n + 1), place));

const read = (...segments: unknown[]): Required<Found> => {
  const found = timeline({ semanticSegments: segments });
  if (found === null) throw new Error("no Timeline");
  return found;
};
function lifeOf(found: Required<Found>) {
  const seen = seenFrom(found.moments, false);
  return { seen, homes: proposeHomes(nightsOf(seen, found.moments, found.nights), seen) };
}
function tripsOf(found: Required<Found>, homes?: Home[]) {
  const life = lifeOf(found);
  return suggest(life.seen, found, [], homes ?? life.homes);
}
const places = (trips: ReturnType<typeof tripsOf>["trips"]) =>
  trips.map((t) => [t.from, t.to, ...t.stays.map((s) => s.town)]);

describe("somebody with two homes", () => {
  // The week in Leeds and every weekend in Manchester, through Huddersfield, where they work two days a week.
  const weeks = Array.from({ length: 50 }, (_, n) => addDays("2026-01-04", n * 7));
  const life = weeks.flatMap((sunday) => [
    ...nights(sunday, 5, LEEDS),
    visit(addDays(sunday, 2), addDays(sunday, 2), HUDDERSFIELD, ["09:00", "17:00"]),
    visit(addDays(sunday, 3), addDays(sunday, 3), HUDDERSFIELD, ["09:00", "17:00"]),
    ...nights(addDays(sunday, 5), 2, MANCHESTER),
  ]);

  it("has both, and no town in between", () => {
    expect(lifeOf(read(...life)).homes.map(({ town, from, to }) => [town, from, to])).toEqual([
      ["Leeds", "", ""],
      ["Manchester", "", ""],
    ]);
  });

  it("is on no trip at either of them, and on one a weekend 50 km away", () => {
    const weekend = addDays(weeks[20], 5);
    const without = life.filter(
      (s) => !(s.startTime.startsWith(weekend) || s.startTime.startsWith(addDays(weekend, 1))),
    );
    const found = read(...without, ...nights(weekend, 2, LIVERPOOL));
    expect(places(tripsOf(read(...life)).trips)).toEqual([]);
    expect(places(tripsOf(found).trips)).toEqual([[weekend, addDays(weekend, 2), "Liverpool"]]);
  });

  it("isn't on a trip on a day out without a night", () => {
    const day = weeks[10];
    const out = visit(day, day, PORTO, ["11:00", "15:00"]);
    expect(places(tripsOf(read(...life, out)).trips)).toEqual([]);
  });
});

describe("somebody who moved", () => {
  const found = read(
    ...nights("2025-01-01", 530, MADRID),
    ...nights(addDays("2025-01-01", 530), 400, LISBON).filter(
      (s) => s.startTime < "2026-12-20" || s.startTime > "2026-12-27",
    ),
    ...nights("2026-12-20", 7, MADRID),
  );

  it("has one home after the other, and a visit to the old one is a trip", () => {
    const { homes } = lifeOf(found);
    expect(homes.map(({ town, from, to }) => [town, from, to])).toEqual([
      ["Madrid", "", "2026-06-15"],
      ["Lisbon", "2026-06-15", ""],
    ]);
    expect(places(tripsOf(found).trips)).toEqual([["2026-12-20", "2026-12-27", "Madrid"]]);
  });

  it("has what they say instead", () => {
    const both: Home[] = [
      { town: "Madrid", country: "ES", from: "", to: "" },
      { town: "Lisbon", country: "PT", from: "", to: "" },
    ];
    expect(places(tripsOf(found, both).trips)).toEqual([]);
    expect(homesOn([{ ...both[0], to: "2026-01-01" }, both[1]], "2026-02-01")).toEqual([both[1]]);
    // Nobody said where they lived in between: whoever is on the way set out from one of them.
    const apart = [
      { ...both[0], to: "2026-01-01" },
      { ...both[1], from: "2026-06-01" },
    ];
    expect(homesOn(apart, "2026-03-01")).toEqual(apart);
    expect(readHomes(JSON.parse(JSON.stringify(writeHomes(both))))).toEqual({
      kind: "ok",
      value: both,
    });
    expect(
      readHomes({ v: 1, homes: [{ ...both[0], from: "2026-02-02", to: "2026-01-01" }] }),
    ).toEqual({ kind: "unreadable" });
  });
});

describe("a long time away", () => {
  const AIRPORT: Position = [100.75, 13.69];
  const home = [...nights("2026-01-01", 120, MADRID), ...nights("2026-08-01", 120, MADRID)];
  const found = read(
    ...home,
    move("FLYING", "2026-05-01", ["09:00", "23:30"], [-3.56, 40.49], AIRPORT),
    visit("2026-05-01", "2026-05-02", AIRPORT, ["23:50", "09:00"]),
    ...nights("2026-05-02", 6, BANGKOK),
    move("FLYING", "2026-05-08", ["12:00", "14:00"], AIRPORT, [105.8, 21.22]),
    ...nights("2026-05-08", 40, HANOI),
    move("FLYING", "2026-06-17", ["22:00", "23:59"], [105.8, 21.22], [-3.56, 40.49]),
  );

  it("is one trip, with the places people would name, and says where it may be two", () => {
    const { trips } = tripsOf(found);
    expect(places(trips)).toEqual([["2026-05-01", "2026-06-17", "Bangkok", "Hanoi"]]);
    expect(reasons(trips[0])).toEqual([null, "country"]);
    expect(trips[0].journeys.map((j) => [j.from.airport, j.to.airport])).toEqual([
      ["MAD", "BKK"],
      ["BKK", "HAN"],
      ["HAN", "MAD"],
    ]);
  });
});

describe("the name of a stay", () => {
  const life = (...trip: unknown[]) =>
    read(...nights("2026-01-01", 150, MADRID), ...trip, ...nights("2026-07-01", 90, MADRID));

  it("is the main town they went to, not the small one they slept in", () => {
    const ALGES: Position = [-9.23, 38.7];
    const trip = nights("2026-06-10", 3, ALGES).flatMap((night, n) => [
      night,
      visit(addDays("2026-06-11", n), addDays("2026-06-11", n), LISBON, ["10:00", "17:00"]),
    ]);
    expect(places(tripsOf(life(...trip)).trips)[0].slice(2)).toEqual(["Lisbon"]);
  });
});

describe("photos", () => {
  const photo = (day: string, hour: number, [east, north]: Position): Moment => {
    const seconds = Date.parse(`${day}T00:00:00Z`) / 1000 + hour * 3600;
    const moment = photoMoment({
      photoTakenTime: { timestamp: String(seconds) },
      geoData: { latitude: north, longitude: east },
    });
    if (moment === null) throw new Error("no photo");
    return moment;
  };
  const home = Array.from({ length: 180 }, (_, n) =>
    photo(addDays("2026-01-01", n * 2), 13, LEEDS),
  );
  const found = (...more: Moment[]): Required<Found> => ({
    ...{ moments: [...home, ...more], flights: [], nights: [], moves: [] },
  });
  const spring = home.filter(({ day }) => day < "2026-04-10" || day > "2026-04-13");

  it("of an evening and the next morning nearby are a night there", () => {
    const weekend = [photo("2026-04-11", 20, MANCHESTER), photo("2026-04-12", 9, MANCHESTER)];
    const all = { ...found(), moments: [...spring, ...weekend] };
    expect(places(tripsOf(all).trips)).toEqual([["2026-04-11", "2026-04-12", "Manchester"]]);
  });

  it("of two days at work nearby are none", () => {
    const work = [photo("2026-04-11", 12, MANCHESTER), photo("2026-04-12", 13, MANCHESTER)];
    const all = { ...found(), moments: [...spring, ...work] };
    expect(places(tripsOf(all).trips)).toEqual([]);
  });

  it("from far away need no evening", () => {
    const far = [photo("2026-04-11", 12, LISBON), photo("2026-04-13", 12, PORTO)];
    const all = { ...found(), moments: [...spring, ...far] };
    expect(places(tripsOf(all).trips)).toEqual([["2026-04-11", "2026-04-13", "Lisbon"]]);
  });
});

describe("the journeys on the ground", () => {
  const moves = (...all: unknown[]) => legsOf(read(...all).moves);

  it("are put together again from the pieces between two stops, and only long ones count", () => {
    const COIMBRA: Position = [-8.42, 40.2];
    const legs = moves(
      move("IN_PASSENGER_VEHICLE", "2026-06-14", ["09:00", "11:00"], LISBON, COIMBRA),
      move("IN_PASSENGER_VEHICLE", "2026-06-14", ["11:40", "13:00"], COIMBRA, PORTO),
      move("IN_PASSENGER_VEHICLE", "2026-06-15", ["09:00", "09:30"], PORTO, [-8.4, 41.55]),
      move("WALKING", "2026-06-15", ["10:00", "18:00"], PORTO, LISBON),
    );
    expect(legs.map((j) => [j.by, j.day, j.time, j.from.town, j.to.town])).toEqual([
      ["car", "2026-06-14", "09:00", "Lisbon", "Porto"],
    ]);
  });

  it("there and back are two, by whatever name a phone gives them", () => {
    const legs = moves(
      move("in train", "2026-06-14", ["08:00", "11:00"], LISBON, PORTO),
      move("in train", "2026-06-14", ["13:00", "16:00"], PORTO, LISBON),
      move("IN_BUS", "2026-06-16", ["08:00", "11:30"], LISBON, PORTO),
      move("IN_FERRY", "2026-06-20", ["08:00", "09:30"], [25.37, 37.1], [25.33, 37.45]),
    );
    expect(legs.map((j) => [j.by, j.from.town, j.to.town])).toEqual([
      ["train", "Lisbon", "Porto"],
      ["train", "Porto", "Lisbon"],
      ["coach", "Lisbon", "Porto"],
      ["ferry", "Náxos", "Mykonos"],
    ]);
  });

  it("go with the trip they are part of, and the others are offered by themselves", () => {
    const found = read(
      ...nights("2026-01-01", 150, LISBON),
      move("IN_TRAIN", "2026-05-31", ["17:00", "20:00"], LISBON, PORTO),
      ...nights("2026-05-31", 3, PORTO),
      move("IN_TRAIN", "2026-06-03", ["17:00", "20:00"], PORTO, LISBON),
      ...nights("2026-06-03", 60, LISBON),
      move("IN_TRAIN", "2026-07-01", ["08:00", "11:00"], LISBON, PORTO),
    );
    const { trips, legs, flights } = tripsOf(found);
    expect(trips).toHaveLength(1);
    expect(trips[0].journeys.map((j) => j.day)).toEqual(["2026-05-31", "2026-06-03"]);
    expect(legs.map((j) => j.day)).toEqual(["2026-07-01"]);
    expect(flights).toEqual([]);
  });
});
