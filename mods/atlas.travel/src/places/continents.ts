// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which continent a country is on, as the United Nations' statistics group them (M49), written by hand: Cyprus, Turkey
// and the Caucasus are in Asia there, and all of Russia in Europe. A share of the world is of the 195 countries that
// are members of the UN or observe it. Every other place with a code of its own is on its continent and in no share.

import { say } from "../../../../src/kit/lib/words";

export type Continent =
  "africa" | "asia" | "europe" | "north-america" | "south-america" | "oceania" | "antarctica";

/** The countries, and then the other places. */
const LISTS: Readonly<Record<Continent, readonly [string, string]>> = {
  europe: [
    "AD AL AT BA BE BG BY CH CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA VA",
    "AX FO GG GI IM JE SJ XK",
  ],
  asia: [
    "AE AF AM AZ BD BH BN BT CN CY GE ID IL IN IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR UZ VN YE",
    "HK MO TW",
  ],
  africa: [
    "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RW SC SD SL SN SO SS ST SZ TD TG TN TZ UG ZA ZM ZW",
    "EH IO RE SH TF YT",
  ],
  "north-america": [
    "AG BB BS BZ CA CR CU DM DO GD GT HN HT JM KN LC MX NI PA SV TT US VC",
    "AI AW BL BM BQ CW GL GP KY MF MQ MS PM PR SX TC VG VI",
  ],
  "south-america": ["AR BO BR CL CO EC GY PE PY SR UY VE", "FK GF GS"],
  oceania: [
    "AU FJ FM KI MH NR NZ PG PW SB TO TV VU WS",
    "AS CC CK CX GU HM MP NC NF NU PF PN TK UM WF",
  ],
  antarctica: ["", "AQ BV"],
};

const NAMES: Readonly<Record<Continent, string>> = {
  europe: say("Europe"),
  asia: say("Asia"),
  africa: say("Africa"),
  "north-america": say("North America"),
  "south-america": say("South America"),
  oceania: say("Oceania"),
  antarctica: say("Antarctica"),
};

export const continentName = (continent: Continent): string => NAMES[continent];

const codes = (list: string): string[] => (list === "" ? [] : list.split(" "));
const CONTINENTS = Object.entries(LISTS) as [Continent, readonly [string, string]][];

interface OfAPlace {
  continent: Continent;
  /** Whether it is one of the 195. */
  counted: boolean;
}
export const PLACED: ReadonlyMap<string, OfAPlace> = new Map<string, OfAPlace>(
  CONTINENTS.flatMap(([continent, [countries, others]]) => [
    ...codes(countries).map((code) => [code, { continent, counted: true }] as const),
    ...codes(others).map((code) => [code, { continent, counted: false }] as const),
  ]),
);

export interface OnContinent {
  continent: Continent;
  /** In the order they came in. */
  countries: readonly string[];
  /** How many of them are among the continent's countries, and how many it has. */
  counted: number;
  of: number;
}

/** The countries by their continent, the continent with the most of them first. */
export function byContinent(countries: readonly string[]): OnContinent[] {
  return CONTINENTS.map(([continent, [all]]) => {
    const here = countries.filter((code) => PLACED.get(code)?.continent === continent);
    return {
      continent,
      countries: here,
      counted: here.filter((code) => PLACED.get(code)?.counted).length,
      of: codes(all).length,
    };
  })
    .filter((c) => c.countries.length > 0)
    .sort((a, b) => b.countries.length - a.countries.length);
}

export const WORLD = [...PLACED.values()].filter((p) => p.counted).length;

/** How much of the world the countries are, in whole percent. One country is 1, not 0. */
export function shareOfWorld(countries: readonly string[]): number {
  const counted = countries.filter((code) => PLACED.get(code)?.counted).length;
  return counted === 0 ? 0 : Math.max(1, Math.round((counted / WORLD) * 100));
}
