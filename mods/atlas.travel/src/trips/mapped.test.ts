// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map shows of the trips and the photos, and where a wish has come true.

import { describe, expect, it } from "vitest";
import type { Seen } from "../exports/seen";
import { airport } from "../places/airports";
import { at, flight, stay, trip } from "../testing";
import { mapped, marks, placeSpot, route, tripsTo, wishesOn } from "./mapped";

const TODAY = "2026-12-20";
const seen: Seen = new Map([
  ["2026-06-01", [{ town: "Berlin", country: "DE", count: 4, at: [13.4, 52.52] }]],
  ["2026-06-02", [{ town: "Berlin", country: "DE", count: 2, at: [13.4, 52.52] }]],
  ["2027-06-02", [{ town: "Rome", country: "IT", count: 2, at: null }]],
]);
const past = trip({
  stays: [stay()],
  journeys: [flight(), flight({ id: "f2", day: "2026-03-10", from: at("LIS"), to: at("LHR") })],
});

describe("the map's marks", () => {
  it("are the towns, each way once whichever way it was flown, and the hotspots", () => {
    const { towns, ways, hot } = mapped([past], seen, null, TODAY);
    expect(towns.map(({ town, times }) => [town, times])).toEqual([
      ["Berlin", 2],
      ["Lisbon", 1],
    ]);
    expect(ways.map(({ times }) => times)).toEqual([2]);
    expect(hot[0]).toEqual({ at: [13.4, 52.52], times: 6 });
  });

  it("are only of the year, and of nothing that is still to come", () => {
    const next = trip({ id: "t2", from: "2027-01-02", to: "2027-01-09", journeys: [flight()] });
    expect(mapped([past, next], seen, 2025, TODAY)).toEqual({
      ...{ towns: [], ways: [], ports: [], hot: [] },
    });
    expect(mapped([next], new Map(), null, TODAY).ways).toEqual([]);
  });

  it("finds a town by its airport when the list of towns calls it something else", () => {
    expect(placeSpot({ town: "New York", country: "US" })?.[1]).toBeCloseTo(40.64, 1);
    expect(placeSpot({ town: "Little Example", country: "FR" })).toBeNull();
  });
});

describe("a trip's own map", () => {
  const place = (town: string, country: string) => ({ airport: null, town, country });
  const spot = (town: string, country: string) => placeSpot({ town, country });

  it("has one line there and back between the airports, and each belongs to its town", () => {
    const { towns, ways, ports } = route(past);
    const [lhr, lis] = ["LHR", "LIS"].map((code) => airport(code)!.at);
    expect(ways).toEqual([{ from: lhr, to: lis, times: 1, guessed: false }]);
    const { dots, ports: shown, ends } = marks({ ways, ports }, towns);
    expect(shown.map(({ name, away }) => [name, away === null])).toEqual([
      ["London Heathrow airport (LHR)", true],
      ["Lisbon Humberto Delgado airport (LIS)", false],
    ]);
    expect(dots.map((dot) => dot.ports)).toEqual([[shown[1].away]]);
    expect(ends).toEqual([]);
  });

  it("has a lone dot where a line ends that is for no town it shows", () => {
    const train = flight({ by: "train", from: place("Paris", "FR"), to: place("Lisbon", "PT") });
    const { towns, ways, ports } = route(trip({ stays: [stay()], journeys: [train] }));
    expect(ports).toEqual([]);
    expect(marks({ ways, ports }, towns).ends).toEqual([spot("Paris", "FR")]);
  });

  it("can end its lines on the towns' dots instead, also before it begins", () => {
    const { towns, ways, ports, countries } = route(past, "towns");
    expect(towns.map(({ town }) => town)).toEqual(["Lisbon"]);
    expect(ways).toEqual([
      { from: spot("London", "GB"), to: towns[0].at, times: 1, guessed: false },
    ]);
    expect(countries).toEqual(["PT"]);
    expect(marks({ ways, ports }, towns).ends).toEqual([spot("London", "GB")]);
  });

  it("follows several days by plane, train and ferry, and dots the way nobody wrote down", () => {
    const long = trip({
      ...{ from: "2026-06-01", to: "2026-06-12" },
      stays: [
        stay({ id: "s1", town: "Athens", country: "GR", from: "2026-06-01", to: "2026-06-04" }),
        stay({ id: "s2", town: "Náxos", country: "GR", from: "2026-06-04", to: "2026-06-08" }),
        stay({ id: "s3", town: "Irákleion", country: "GR", from: "2026-06-08", to: "2026-06-12" }),
      ],
      journeys: [
        flight({ id: "j1", day: "2026-06-01", from: at("LHR"), to: at("ATH") }),
        // The port is some way out of the town.
        flight({
          ...{ id: "j2", by: "ferry", day: "2026-06-04" },
          ...{ from: place("Piraeus", "GR"), to: place("Náxos", "GR") },
        }),
        flight({ id: "j3", day: "2026-06-12", from: at("HER"), to: at("LHR") }),
      ],
    });
    const { ways, towns } = route(long, "towns");
    const [athens, naxos, crete] = towns.map(({ at }) => at);
    const london = spot("London", "GB");
    expect(ways.map(({ from, to, guessed }) => [from, to, guessed])).toEqual([
      [london, athens, false],
      [athens, naxos, false],
      [naxos, crete, true],
      [crete, london, false],
    ]);
    const [lhr, ath, her] = ["LHR", "ATH", "HER"].map((code) => airport(code)!.at);
    expect(route(long).ways.map(({ from, to }) => [from, to])).toEqual([
      [lhr, ath],
      // The ferry sets out from the town, whose dot the airport belongs to.
      [athens, naxos],
      [naxos, crete],
      [her, lhr],
    ]);
  });

  it("takes the changes of one day in the order they fit together", () => {
    const change = (id: string, from: string, to: string) =>
      flight({ id, day: "2026-03-03", from: at(from), to: at(to) });
    const { ways } = route(
      trip({
        journeys: [change("a", "LHR", "CDG"), change("b", "LIS", "OPO"), change("c", "CDG", "LIS")],
      }),
    );
    expect(ways.map(({ guessed }) => guessed)).toEqual([false, false, false]);
  });
});

it("finds the trips to a country or a town, the newest first", () => {
  const older = trip({
    ...{ id: "t2", from: "2024-03-03", to: "2024-03-05" },
    stays: [stay({ town: "Porto", from: "2024-03-03", to: "2024-03-05" })],
  });
  const ids = (country: string, town: string | null) =>
    tripsTo([older, past], { country, town }).map(({ id }) => id);
  expect(ids("PT", null)).toEqual(["t1", "t2"]);
  expect(ids("PT", "Porto")).toEqual(["t2"]);
  expect(ids("FR", null)).toEqual([]);
});

it("ticks the wishes that came true", () => {
  const wish = (town: string, country: string) => ({ id: town + country, town, country, note: "" });
  const all = [wish("", "PT"), wish("lisbon", "PT"), wish("Porto", "PT"), wish("", "GB")];
  const been = { countries: ["PT"], towns: [{ town: "Lisbon", country: "PT" }] };
  expect(wishesOn(all, been, "GB").map(({ done }) => done)).toEqual([true, true, false, true]);
});
