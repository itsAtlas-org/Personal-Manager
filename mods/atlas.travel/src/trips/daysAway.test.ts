// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { readTripsAnswer } from "../../../../src/kit/tripData";
import type { Home } from "../exports/homes";
import type { Seen, Spot } from "../exports/seen";
import { flight, stay, trip } from "../testing";
import { daysAway } from "./daysAway";

const TODAY = "2026-12-31";
const LEEDS: Home[] = [{ town: "Leeds", country: "GB", from: "", to: "" }];
const spot = (town: string, country: string, count = 3): Spot => ({
  ...{ town, country, count, at: null },
});
const leeds = (count = 3) => spot("Leeds", "GB", count);
const seen = (days: Record<string, Spot[]>): Seen => new Map(Object.entries(days));
const none: Seen = new Map();

const way = trip({
  ...{ from: "2026-03-03", to: "2026-03-10", name: "" },
  stays: [
    stay({ from: "2026-03-03", to: "2026-03-07" }),
    stay({ id: "s2", town: "Porto", from: "2026-03-07", to: "2026-03-10" }),
  ],
});
const towns = (of: ReturnType<typeof daysAway>) =>
  of.towns.map(({ town, from, to }) => [town, from.slice(5), to.slice(5)]);

describe("what Travel leaves for Health", () => {
  it("is a trip by its name with the town of each day, as PM hands it on", () => {
    const left = daysAway([way], none, LEEDS, TODAY);
    expect(left.trips).toEqual([
      { name: "Lisbon and Porto", from: "2026-03-03", to: "2026-03-10" },
    ]);
    expect(towns(left)).toEqual([
      ["Lisbon", "03-03", "03-06"],
      ["Porto", "03-07", "03-10"],
    ]);
    const answer = { left: [{ mod: "atlas.travel", ...left }] };
    expect(readTripsAnswer(answer)).toEqual(answer.left);
  });

  it("has where a trip without places was between its journeys", () => {
    const journeys = [
      flight({ day: "2026-03-03" }),
      flight({ id: "f2", day: "2026-03-08", from: flight().to, to: flight().from }),
    ];
    const left = daysAway([{ ...way, stays: [], journeys }], none, LEEDS, TODAY);
    expect(towns(left)).toEqual([["Lisbon", "03-03", "03-10"]]);
  });

  it("goes by the photos where they know better, and by no day at home", () => {
    const left = daysAway(
      [way],
      seen({
        // They set out from home.
        "2026-03-03": [leeds(9), spot("Lisbon", "PT", 1)],
        "2026-03-05": [spot("Sintra", "PT"), spot("Lisbon", "PT", 1)],
        // Home again, so the last place of the trip stands.
        "2026-03-10": [leeds()],
        "2026-05-01": [leeds(2), spot("London", "GB", 1)],
        "2026-05-02": [spot("London", "GB", 4), leeds(2)],
        "2026-05-03": [spot("London", "GB")],
        "2027-05-03": [spot("London", "GB")],
      }),
      LEEDS,
      TODAY,
    );
    expect(towns(left)).toEqual([
      ["Lisbon", "03-03", "03-04"],
      ["Sintra", "03-05", "03-05"],
      ["Lisbon", "03-06", "03-06"],
      ["Porto", "03-07", "03-10"],
      ["London", "05-02", "05-03"],
    ]);
    expect(left.trips).toHaveLength(1);
  });

  it("says of no day outside a trip where it was, as long as no home is known", () => {
    const days = seen({ "2026-03-05": [spot("Sintra", "PT")], "2026-05-02": [leeds()] });
    for (const homes of [[], [{ ...LEEDS[0], town: "Nowhere at all" }]]) {
      expect(towns(daysAway([way], days, homes, TODAY))).toEqual([
        ["Lisbon", "03-03", "03-04"],
        ["Sintra", "03-05", "03-05"],
        ["Lisbon", "03-06", "03-06"],
        ["Porto", "03-07", "03-10"],
      ]);
    }
  });

  it("leaves out a trip that only a month is known of, and never has an exact spot", () => {
    const vague = {
      ...way,
      id: "t2",
      known: "month" as const,
      from: "2025-05-01",
      to: "2025-05-31",
    };
    const exact = { ...spot("London", "GB"), at: [-0.1276, 51.5072] as const };
    const left = daysAway(
      [vague],
      seen({ "2026-05-02": [{ ...exact, at: [...exact.at] }] }),
      LEEDS,
      TODAY,
    );
    expect(left.trips).toEqual([]);
    expect(towns(left)).toEqual([["London", "05-02", "05-02"]]);
    expect(JSON.stringify(left)).not.toMatch(/51\.5|-0\.1/);
  });

  it("keeps the newest where there is too much of it, and a long name to one line of PM's length", () => {
    const days: Record<string, Spot[]> = {};
    for (let n = 1; n <= 28; n += 1)
      days[`2026-05-${String(n).padStart(2, "0")}`] = [
        n % 2 ? spot("London", "GB") : spot("Lisbon", "PT"),
      ];
    const left = daysAway([], seen(days), LEEDS, TODAY, 1000);
    expect(JSON.stringify(left).length).toBeLessThanOrEqual(1000);
    expect(left.towns[left.towns.length - 1].to).toBe("2026-05-28");
    const long = trip({
      name: "",
      stays: ["a", "b"].map((id) => stay({ id, town: `${id}${"x".repeat(79)}` })),
    });
    expect(Array.from(daysAway([long], none, LEEDS, TODAY).trips[0].name)).toHaveLength(120);
  });
});
