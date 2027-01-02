// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which places are offered for PM's own list. All of it is invented: a room in London for the week and a family in
// Leeds at the weekend, an office, a week away, a photo at sea and one in a village beside a city.

import { describe, expect, it } from "vitest";
import { readOffered } from "../../../../src/kit/mapData";
import { distance, type Position } from "../places/world";
import { addDays } from "../trips/days";
import type { Home } from "./homes";
import type { Moment } from "./moments";
import { oftenAt } from "./often";
import { NOWHERE, seenFrom, townsOnly } from "./seen";

const ROOM: Position = [-0.1032, 51.5321];
const OFFICE: Position = [-0.0785, 51.5138];
const FAMILY: Position = [-1.5601, 53.8302];
const LISBON: Position = [-9.14, 38.71];
const SEA: Position = [-30.5, 45.2];
/** A few kilometres outside York. */
const VILLAGE: Position = [-1.0102, 54.0201];
const TODAY = "2026-12-31";
const HOMES: Home[] = [
  { town: "London", country: "GB", from: "", to: "" },
  { town: "Leeds", country: "GB", from: "", to: "" },
];

let n = 0;
const moment = (day: string, time: string, at: Position): Moment => ({
  ...{ day, time, at },
  key: String((n += 1)),
});

/** A year of it, beginning on a Monday. */
function year(): Moment[] {
  const all: Moment[] = [];
  for (let i = 0; i < 360; i += 1) {
    const day = addDays("2026-01-05", i);
    if (i >= 140 && i < 147) {
      all.push(moment(day, "13:00", LISBON));
      continue;
    }
    const week = i % 7;
    if (week < 5) {
      // The phone is never in quite the same place.
      const wobble: Position = [ROOM[0] + ((i % 3) - 1) * 0.0006, ROOM[1] + (i % 2) * 0.0005];
      all.push(
        moment(day, "08:00", wobble),
        moment(day, "10:00", OFFICE),
        moment(day, "15:00", OFFICE),
      );
      if (week < 4) all.push(moment(day, "21:00", wobble));
      else all.push(moment(day, "22:00", FAMILY));
    } else {
      all.push(moment(day, "11:00", FAMILY));
      if (week === 5) all.push(moment(day, "21:00", FAMILY));
      else all.push(moment(day, "22:30", ROOM));
    }
  }
  return [...all, moment("2026-06-14", "12:00", SEA), moment("2026-08-09", "14:00", VILLAGE)];
}

const near = (at: readonly [number, number], spot: Position) =>
  distance([at[0], at[1]], spot) < 0.15;

describe("the places somebody was often at", () => {
  const seen = seenFrom(year(), true);

  it("are both homes and the office, and not the week away, the sea or the village", () => {
    const found = oftenAt(seen, HOMES, TODAY);
    expect(found.map(({ name, kind, exact }) => [name, kind, exact])).toEqual([
      ["Home in London", "home", "spot"],
      ["Home in Leeds", "home", "spot"],
      ["Work in London", "work", "spot"],
    ]);
    // The office has more days than either home, and is taken for neither.
    expect(near(found[0].at, ROOM)).toBe(true);
    expect(near(found[1].at, FAMILY)).toBe(true);
    expect(near(found[2].at, OFFICE)).toBe(true);
    expect(found[1].nights).toBeGreaterThan(40);
    expect(found[2].days).toBeGreaterThan(200);
    expect(found[2].nights).toBeUndefined();
  });

  it("are no more exact than what Travel keeps", () => {
    const found = oftenAt(townsOnly(seen), HOMES, TODAY);
    // The office is in the town they live in, so nothing says that there is one.
    expect(found.map(({ name, exact }) => [name, exact])).toEqual([
      ["Home in London", "town"],
      ["Home in Leeds", "town"],
    ]);
  });

  it("have a home's word alone when there is one, and an old home isn't one any more", () => {
    const homes: Home[] = [
      { town: "Leeds", country: "GB", from: "2026-07-01", to: "" },
      { town: "London", country: "GB", from: "", to: "2026-06-30" },
    ];
    expect(oftenAt(seen, homes, TODAY).map(({ name, kind }) => [name, kind])).toEqual([
      ["Home", "home"],
      ["Old home in London", "other"],
      ["Work in London", "work"],
    ]);
  });

  it("have the town where many nights were spent over the years", () => {
    const visits = [1, 4, 8].flatMap((month) =>
      Array.from({ length: 7 }, (_, i) => moment(addDays(`2026-0${month}-02`, i), "12:00", LISBON)),
    );
    const often = oftenAt(seenFrom(visits, false), HOMES.slice(0, 1), TODAY);
    expect(often).toContainEqual(
      expect.objectContaining({ name: "Lisbon", kind: "other", exact: "town", nights: 18 }),
    );
    const exact = oftenAt(seenFrom(visits, true), HOMES.slice(0, 1), TODAY);
    expect(exact).toContainEqual(expect.objectContaining({ name: "Lisbon", exact: "spot" }));
  });

  it("are what PM takes, and none without a day or a home", () => {
    expect(readOffered({ places: oftenAt(seen, HOMES, TODAY) })).toHaveLength(3);
    expect(oftenAt(NOWHERE, [], TODAY)).toEqual([]);
    // Nothing after today, and no town that isn't on Travel's list.
    expect(oftenAt(seen, [{ ...HOMES[0], town: "Nowhere" }], "2026-01-06")).toEqual([]);
  });
});
