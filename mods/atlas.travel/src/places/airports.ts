// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The airports the mod knows, looked up on this computer: by their three letters, and by what a person
// types.

import type { End } from "../trips/types";
import { AIRPORTS } from "./airports.data";
import { distance, type Position } from "./world";

export interface Airport {
  code: string;
  /** "London Gatwick", or the town where it has no name of its own. */
  name: string;
  town: string;
  country: string;
  at: Position;
  /** 2 is the largest. */
  size: number;
  /** What it is looked for by, folded. */
  words: string;
}

interface Listed extends Airport {
  /** What it is called, in whole. */
  names: readonly string[];
}

/** Letters alike however they are written: no accents, no capitals. */
export const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

let all: readonly Listed[] | null = null;
let byCode: ReadonlyMap<string, Airport> = new Map();
/** By the town's name, and by each name that is whole, folded, the largest first: "london", "lisboa". */
const byTown = new Map<string, Airport[]>();
const byName = new Map<string, Airport[]>();
// Airports that closed or got other letters, as the lines of AIRPORTS are, by hand. A flight from years ago says
// these. They are known by their letters alone and never offered, so that a town isn't in the list twice.
const GONE = `ADA|Şakirpaşa|Adana|TR|3698|3528|0
DOK||Donetsk|UA|4807|3774|0
DSA|Robin Hood|Doncaster|GB|5347|-100|0
ETH||Eilat|IL|2956|3496|0
FBU|Oslo Fornebu|Oslo|NO|5990|1062|0
FRU|Manas|Bishkek|KG|4306|7448|0
KIV||Chişinău|MD|4693|2893|0
MJV|San Javier|Murcia|ES|3778|-81|0
MLH|EuroAirport Basel-Mulhouse-Freiburg|Mulhouse|FR|4760|752|0
NAY|Beijing Nanyuan|Beijing|CN|3978|11639|0
PBI||West Palm Beach|US|2668|-8010|0
REP||Siem Reap|KH|1341|10381|0
RYG|Moss Rygge|Moss|NO|5938|1079|0
SDV|Sde Dov|Tel Aviv|IL|3211|3478|0
SXF|Berlin Schönefeld|Berlin|DE|5238|1352|0
THF|Berlin Tempelhof|Berlin|DE|5247|1340|0
TIP||Tripoli|LY|3266|1316|0
TSE|Nursultan Nazarbayev|Astana|KZ|5102|7147|0
TXL|Berlin Tegel|Berlin|DE|5256|1329|0
ZQW||Zweibrücken|DE|4921|740|0`;

const largest = (a: Airport, b: Airport): number => b.size - a.size;

function airportIn(line: string): Listed {
  const [code, name, town, country, north, east, size, also = ""] = line.split("|");
  return {
    code,
    name: name || town,
    town,
    country,
    at: [Number(east) / 100, Number(north) / 100],
    size: Number(size),
    words: ` ${fold(`${town} ${name} ${also}`)}`,
    names: [name, ...also.split(",")],
  };
}

function airports(): readonly Airport[] {
  if (all === null) {
    const into = (map: Map<string, Airport[]>, name: string, one: Airport) => {
      const list = map.get(name);
      if (list) list.push(one);
      else map.set(name, [one]);
    };
    all = AIRPORTS.split("\n").map(airportIn);
    for (const one of all) {
      into(byTown, fold(one.town), one);
      for (const whole of one.names) if (whole) into(byName, fold(whole), one);
    }
    for (const list of [...byTown.values(), ...byName.values()]) list.sort(largest);
    byCode = new Map([...GONE.split("\n").map(airportIn), ...all].map((a) => [a.code, a]));
  }
  return all;
}

export function airport(code: string | null): Airport | null {
  if (code === null) return null;
  airports();
  return byCode.get(code) ?? null;
}

export const endOf = ({ code, town, country }: Airport): End => ({ airport: code, town, country });

/** The best matches for what was typed, at most `most`. The three letters come first, then the town
 *  of that name, a town or airport that begins so, and any name with a word that does; a larger airport before a smaller. */
export function findAirports(typed: string, most: number): Airport[] {
  const wanted = fold(typed);
  if (wanted.length < 2) return [];
  const found: { airport: Airport; rank: number; how: number }[] = [];
  for (const one of airports()) {
    let how: number;
    if (one.code.toLowerCase() === wanted) how = 0;
    else if (fold(one.town) === wanted) how = 1;
    else if (fold(one.town).startsWith(wanted) || fold(one.name).startsWith(wanted)) how = 2;
    else if (one.words.includes(` ${wanted}`)) how = 3;
    else continue;
    // A large one with the word anywhere in its names is meant more often than a field near a small town.
    found.push({ airport: one, rank: how === 0 ? 0 : how - one.size, how });
  }
  return found
    .sort((a, b) => a.rank - b.rank || a.how - b.how || (a.airport.code < b.airport.code ? -1 : 1))
    .slice(0, most)
    .map((f) => f.airport);
}

/** Shorter words are found in too many names. */
const WORDS_LEAST = 5;

/** The airports of the town that is called so, the largest first; or of no town, the ones with these words in
 *  their names. `words` are folded. */
export function airportsNamed(words: string): readonly Airport[] {
  const every = airports();
  return (
    byTown.get(words) ??
    (words.length < WORDS_LEAST
      ? []
      : every.filter((a) => `${a.words} `.includes(` ${words} `)).sort(largest))
  );
}

export const airportsIn = (country: string): readonly Airport[] =>
  airports().filter((a) => a.country === country);

/** The towns of the airports that are called so in whole: "lisboa" is Lisbon's. `words` are folded. */
export function townsOfAirports(words: string): readonly Airport[] {
  airports();
  return byName.get(words) ?? [];
}

/** How far from an airport's middle somebody who flew can have been. */
const AT_AIRPORT_KM = 30;

/** The airport a flight that began or ended here was at. A large one is likelier than a small one beside it. */
export function nearestAirport(at: Position): End | null {
  let best: Airport | null = null;
  let least = Infinity;
  for (const one of airports()) {
    if (Math.abs(one.at[1] - at[1]) > 0.5) continue;
    const far = distance(one.at, at);
    const score = far + (2 - one.size) * 10;
    if (far > AT_AIRPORT_KM || score >= least) continue;
    best = one;
    least = score;
  }
  return best === null ? null : endOf(best);
}

export interface Town {
  town: string;
  country: string;
}

/** Towns the mod knows by their airport, for a place that is typed. */
export function findTowns(typed: string, most: number): Town[] {
  const wanted = fold(typed);
  if (wanted.length < 2) return [];
  const found = new Map<string, Town & { size: number }>();
  for (const { town, country, size } of airports()) {
    if (!fold(town).startsWith(wanted)) continue;
    const key = `${country}:${town}`;
    if ((found.get(key)?.size ?? -1) < size) found.set(key, { town, country, size });
  }
  return [...found.values()]
    .sort((a, b) => b.size - a.size || (a.town < b.town ? -1 : 1))
    .slice(0, most)
    .map(({ town, country }) => ({ town, country }));
}
