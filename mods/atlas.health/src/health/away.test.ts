// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  awayOf,
  besideHome,
  beforeTrip,
  daysAwayIn,
  isDayAway,
  isNightAway,
  tripsIn,
  usualAtHome,
  whereOn,
  withPlaces,
} from "./away";
import { addDays, stepsOf } from "./days";
import { seriesOf } from "./figures";
import { HOLIDAY, TODAY, TRIPS } from "./testing";
import { usualOn } from "./usual";

const AWAY = awayOf(TRIPS);
const NOWHERE = awayOf([]);

describe("when they were away", () => {
  it("is every day of a trip and of a town, as long as it goes on", () => {
    expect(AWAY.stretches).toEqual([
      { from: "2026-01-10", to: "2026-01-11" },
      { from: "2026-02-24", to: "2026-03-02" },
    ]);
    expect(
      awayOf([
        {
          mod: "a.b",
          trips: [
            { name: "Long", from: "2026-01-01", to: "2026-01-20" },
            { name: "In it", from: "2026-01-05", to: "2026-01-06" },
          ],
          towns: [],
        },
        {
          mod: "c.d",
          trips: [],
          towns: [{ town: "York", country: "GB", from: "2026-01-21", to: "2026-01-22" }],
        },
      ]).stretches,
    ).toEqual([{ from: "2026-01-01", to: "2026-01-22" }]);
    expect(daysAwayIn(AWAY, { from: "2026-01-11", to: "2026-02-26" })).toBe(3);
  });

  it("is the first day but not the night before it", () => {
    expect([isDayAway(AWAY, "2026-02-24"), isNightAway(AWAY, "2026-02-24")]).toEqual([true, false]);
    expect([isDayAway(AWAY, "2026-03-02"), isNightAway(AWAY, "2026-03-02")]).toEqual([true, true]);
    expect([isDayAway(AWAY, "2026-03-03"), isNightAway(AWAY, "2026-03-03")]).toEqual([
      false,
      false,
    ]);
  });

  it("names the town, the trip and the how manyth day of it", () => {
    expect(whereOn(AWAY, "2026-02-28")).toEqual({
      town: "Porto",
      trip: { name: "Portugal", from: "2026-02-24", to: "2026-03-02", day: 5, days: 7 },
    });
    expect(whereOn(AWAY, "2026-01-10")).toEqual({ town: "Leeds", trip: null });
    expect(whereOn(AWAY, TODAY)).toBeNull();
  });

  it("stands at a chart's days, and leaves those at home as they are", () => {
    const steps = stepsOf("week", { from: "2026-03-02", to: "2026-03-09" });
    const places = withPlaces(steps, AWAY, (day, place) => `${day}, ${place}`);
    expect(places[0]).toEqual({ ...steps[0], name: `${steps[0].name}, Porto`, away: "Portugal" });
    expect(places.slice(1)).toEqual(steps.slice(1));
    expect(withPlaces(steps, null, () => "")).toEqual(steps);
  });
});

describe("what is usual", () => {
  const steps = seriesOf(HOLIDAY, "steps", TODAY);

  it("goes by the days at home, and says so many days as it is made of", () => {
    expect(usualOn(steps, TODAY)?.average).toBeGreaterThan(9000);
    const home = usualAtHome(steps, TODAY, AWAY);
    expect(home?.average).toBeLessThan(8100);
    expect(home?.days).toBe(23);
    expect(usualAtHome(steps, TODAY, null)).toEqual(usualOn(steps, TODAY));
    expect(usualAtHome(steps, TODAY, NOWHERE)).toEqual(usualOn(steps, TODAY));
  });

  it("goes by all days when too few were at home", () => {
    const whole = awayOf([
      { mod: "a.b", trips: [{ name: "Round", from: "2026-01-20", to: TODAY }], towns: [] },
    ]);
    expect(usualAtHome(steps, TODAY, whole)).toEqual(usualOn(steps, TODAY));
  });
});

describe("the days away beside those at home", () => {
  const month = { from: "2026-02-01", to: "2026-03-01" };

  it("are averages of each, with a night counted where it was slept", () => {
    const rows = besideHome(HOLIDAY, AWAY, month, month, TODAY);
    expect(rows.map(({ key, days }) => [key, days])).toEqual([
      ["steps", { home: 23, away: 5 }],
      ["sleep", { home: 24, away: 4 }],
      ["bed", { home: 24, away: 4 }],
      ["up", { home: 24, away: 4 }],
      ["resting_heart_rate", { home: 23, away: 5 }],
    ]);
    const [steps, sleep] = rows;
    expect(steps.away).toBe(16000);
    expect(sleep.home - sleep.away).toBeGreaterThan(50);
  });

  it("aren't said of a few", () => {
    expect(
      besideHome(HOLIDAY, AWAY, month, { from: "2026-02-24", to: "2026-03-05" }, TODAY),
    ).toEqual([]);
    const two = { from: "2026-02-23", to: "2026-02-26" };
    expect(besideHome(HOLIDAY, AWAY, two, month, TODAY)).toEqual([]);
    expect(besideHome(HOLIDAY, NOWHERE, month, month, TODAY)).toEqual([]);
  });

  it("are, of one trip, beside the month before it", () => {
    const [trip] = AWAY.trips;
    const before = beforeTrip(trip);
    expect(before).toEqual({ from: "2026-01-25", to: "2026-02-24" });
    const rows = besideHome(
      HOLIDAY,
      AWAY,
      { from: trip.from, to: addDays(trip.to, 1) },
      before,
      TODAY,
    );
    expect(rows[0]).toMatchObject({ key: "steps", days: { home: 30, away: 7 } });
  });
});

describe("the trips in short", () => {
  it("are those the days are in, whole, and only what has been", () => {
    const march = { from: "2026-03-01", to: "2026-04-01" };
    expect(tripsIn(HOLIDAY, AWAY, march, TODAY)).toEqual([
      {
        name: "Portugal",
        from: "2026-02-24",
        to: "2026-03-02",
        days: 7,
        towns: ["Lisbon", "Porto"],
        steps: 16000,
        asleep: expect.any(Number),
      },
    ]);
    expect(tripsIn(HOLIDAY, AWAY, { from: "2026-03-03", to: "2026-04-01" }, TODAY)).toEqual([]);
    const later = awayOf([
      { mod: "a.b", trips: [{ name: "Soon", from: "2026-03-20", to: "2026-03-22" }], towns: [] },
      { mod: "c.d", trips: [{ name: "Old", from: "2020-03-20", to: "2026-03-22" }], towns: [] },
    ]);
    expect(tripsIn(HOLIDAY, later, march, TODAY).map(({ name }) => name)).toEqual(["Old"]);
  });
});
