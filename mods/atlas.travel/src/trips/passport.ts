// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The passport: a stamp for each country somebody has been to, and what there is to collect on the way. All of it is
// worked out from the trips, so there is nothing to tick.

import type { Seen } from "../exports/seen";
import { byContinent } from "../places/continents";
import { COUNTRIES_WITH_REGIONS, regionOf, type Region } from "../places/regions";
import type { Been } from "./been";
import { hasBegun, inOrder, visits } from "./trip";
import type { Day, Known, Means, Place, Trip } from "./types";
import { say } from "../../../../src/kit/lib/words";
import { placeSpot } from "./mapped";

export interface Stamp {
  country: string;
  /** The first place there, by a trip or by a photo. */
  town: string;
  /** When that was, as well as it is known. */
  day: Day | "";
  known: Known;
  /** How they came into the country, or null when nobody said. */
  by: Means | null;
  /** How many trips went there. */
  trips: number;
}

/** One for each country, in the order they were first seen. The ones nobody knows the day of come last. */
export function stamps(
  trips: readonly Trip[],
  seen: Seen,
  home: string | null,
  today: Day,
): Stamp[] {
  const found = new Map<string, Stamp>();
  const before = (a: Day | "", b: Day | "") => a !== "" && (b === "" || a < b);
  for (const trip of trips) {
    if (!hasBegun(trip, today)) continue;
    const here = new Set<string>();
    for (const { country, town, day } of visits(trip)) {
      if (country === home || day > today) continue;
      const have = found.get(country);
      const count = (have?.trips ?? 0) + (here.has(country) ? 0 : 1);
      here.add(country);
      if (have && !before(day, have.day)) {
        have.trips = count;
        continue;
      }
      const into = inOrder(trip.journeys).find(
        ({ from, to }) => to.country === country && from.country !== country,
      );
      const known = day === "" ? "none" : trip.known;
      found.set(country, { country, town, day, known, by: into?.by ?? null, trips: count });
    }
  }
  for (const [day, spots] of seen) {
    if (day > today) continue;
    for (const { country, town } of spots) {
      if (country === home) continue;
      const have = found.get(country);
      if (have && !before(day, have.day)) continue;
      found.set(country, { country, town, day, known: "day", by: null, trips: have?.trips ?? 0 });
    }
  }
  const last = (day: Day | "") => (day === "" ? "9999" : day);
  return [...found.values()].sort((a, b) => (last(a.day) < last(b.day) ? -1 : 1));
}

/** Something to collect: how much there is of it, and the next mark. */
export interface Challenge {
  id: string;
  name: string;
  have: number;
  goal: number;
  /** How many marks are behind it already. */
  passed: number;
  /** What it counts in: kilometres, or things. */
  of: "km" | "number";
  /** The countries that are still missing, for one that is a list of them. */
  missing?: readonly string[];
}

const codes = (list: string): readonly string[] => list.split(" ");

const SETS: readonly { id: string; name: string; countries: readonly string[] }[] = [
  { id: "benelux", name: say("Benelux"), countries: codes("BE NL LU") },
  { id: "baltic", name: say("The Baltic states"), countries: codes("EE LV LT") },
  { id: "nordic", name: say("The Nordic countries"), countries: codes("DK FI IS NO SE") },
  { id: "alps", name: say("All around the Alps"), countries: codes("AT CH DE FR IT LI MC SI") },
  {
    id: "eu",
    name: say("The European Union"),
    countries: codes(
      "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK",
    ),
  },
  { id: "caucasus", name: say("The Caucasus"), countries: codes("AM AZ GE") },
  { id: "gulf", name: say("The Gulf states"), countries: codes("AE BH KW OM QA SA") },
  {
    id: "southeast-asia",
    name: say("Southeast Asia"),
    countries: codes("BN ID KH LA MM MY PH SG TH TL VN"),
  },
  {
    id: "central-america",
    name: say("Central America"),
    countries: codes("BZ CR GT HN NI PA SV"),
  },
  { id: "small", name: say("The five smallest"), countries: codes("MC NR SM TV VA") },
];

/** Once round the equator, and to the Moon. */
const ROUND_KM = 40_075;
const MOON_KM = 384_400;

function marks(
  id: string,
  name: string,
  have: number,
  goals: readonly number[],
  of: Challenge["of"] = "number",
): Challenge {
  const passed = goals.filter((goal) => have >= goal).length;
  return { id, name, have, goal: goals[Math.min(passed, goals.length - 1)], passed, of };
}

/** The marks, and the groups of countries that the person has been to one of, the nearest to whole first. The home
 *  country counts in a group: somebody who lives there has it. */
export function challenges(
  { countries, flights, flown, nights, airports }: Been,
  home: string | null,
): { marks: Challenge[]; sets: Challenge[] } {
  const continents = byContinent(countries).length;
  const have = new Set(home === null ? countries : [...countries, home]);
  const sets = SETS.map(({ id, name, countries: all }): Challenge => {
    const missing = all.filter((country) => !have.has(country));
    const count = all.length - missing.length;
    const whole = missing.length === 0;
    return {
      ...{ id, name, have: count, goal: all.length, passed: whole ? 1 : 0, of: "number", missing },
    };
  });
  return {
    marks: [
      marks("countries", say("Countries"), countries.length, [5, 10, 25, 50, 75, 100, 150, 195]),
      marks("continents", say("Continents"), continents, [2, 3, 4, 5, 6, 7]),
      marks("flights", say("Flights"), flights, [10, 25, 50, 100, 250, 500, 1000, 2500]),
      marks("airports", say("Airports"), airports.length, [5, 10, 25, 50, 100, 200]),
      marks("nights", say("Nights away"), nights, [7, 30, 100, 365, 1000, 3650]),
      flown < ROUND_KM * 5
        ? marks(
            "round",
            say("Around the Earth"),
            flown,
            [1, 2, 3, 5].map((n) => n * ROUND_KM),
            "km",
          )
        : marks(
            "moon",
            say("To the Moon"),
            flown,
            [1, 2].map((n) => n * MOON_KM),
            "km",
          ),
    ],
    sets: sets
      .filter((set) => set.missing?.some((c) => c !== home) || set.passed > 0)
      .sort((a, b) => b.have / b.goal - a.have / a.goal || a.goal - b.goal),
  };
}

export interface InRegions {
  country: string;
  /** The ones the person has been to. */
  been: readonly Region[];
}

/** The regions somebody has been to, for each country that has them here. The home country is one too: this counts
 *  where they have travelled in it. */
export function inRegions(towns: readonly Place[]): InRegions[] {
  return COUNTRIES_WITH_REGIONS.flatMap((country): InRegions[] => {
    const been = new Map<string, Region>();
    for (const place of towns) {
      const at = place.country === country ? placeSpot(place) : null;
      const region = at && regionOf(place, at);
      if (region) been.set(region.code, region);
    }
    return been.size === 0 ? [] : [{ country, been: [...been.values()] }];
  }).sort((a, b) => b.been.length - a.been.length);
}
