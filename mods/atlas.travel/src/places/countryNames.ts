// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Places that are only a country so far. "China" is where a flight goes and not an airport's name, though there is
// a China Bay in Sri Lanka and a town of Lebanon in New Hampshire.

import { perRegion } from "../../../../src/kit/lib/region";
import { airportsIn, findAirports, findTowns, fold, type Airport, type Town } from "./airports";
import { largestTowns, reachOf, townsFrom } from "./towns";
import { countries } from "./world";

/** What a country is called beside its name in English and in the person's language. */
const ALSO: Readonly<Record<string, string>> = {
  uk: "GB",
  "great britain": "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  "northern ireland": "GB",
  usa: "US",
  us: "US",
  "united states of america": "US",
  deutschland: "DE",
  espana: "ES",
  italia: "IT",
  nederland: "NL",
  "the netherlands": "NL",
  holland: "NL",
  brasil: "BR",
  osterreich: "AT",
  schweiz: "CH",
  suisse: "CH",
  "czech republic": "CZ",
  turkey: "TR",
  uae: "AE",
  burma: "MM",
  myanmar: "MM",
  korea: "KR",
  "hong kong": "HK",
  macau: "MO",
  macao: "MO",
  "ivory coast": "CI",
  "mainland china": "CN",
};

const names = perRegion((): ReadonlyMap<string, string> => {
  const found = new Map(Object.entries(ALSO));
  let english: Intl.DisplayNames | null;
  try {
    english = new Intl.DisplayNames("en", { type: "region" });
  } catch {
    english = null;
  }
  for (const { code, name } of countries()) {
    for (const one of [english?.of(code) ?? "", name]) {
      if (fold(one) !== "") found.set(fold(one), code);
    }
  }
  return found;
});

/** The country that is called so, or null. `words` are folded. */
export const countryNamed = (words: string): string | null => names().get(words) ?? null;

/** A country's airports, the ones of its large towns first. */
function airportsOf(country: string): Airport[] {
  const people = new Map<Airport, number>();
  for (const one of airportsIn(country)) people.set(one, reachOf(one));
  return [...people.keys()].sort(
    (a, b) =>
      b.size - a.size || (people.get(b) ?? 0) - (people.get(a) ?? 0) || (a.code < b.code ? -1 : 1),
  );
}

/** The one airport that a country has, or null where it has several to choose from. */
export function onlyAirport(country: string): Airport | null {
  const all = airportsIn(country).filter((a) => a.size > 0);
  return all.length === 1 ? all[0] : null;
}

/** What is there already, and then what isn't yet. */
function joined<T>(lists: readonly (readonly T[])[], key: (one: T) => string, most: number): T[] {
  const all = new Map<string, T>();
  for (const one of lists.flat()) if (!all.has(key(one))) all.set(key(one), one);
  return [...all.values()].slice(0, most);
}

/** The airports to offer for what was typed. For a country's name they are its own, after one of these letters and
 *  the ones of a town of that name, as in Singapore. */
export function offeredAirports(typed: string, most: number): Airport[] {
  const wanted = fold(typed);
  const country = countryNamed(wanted);
  const found = findAirports(typed, most);
  if (country === null) return found;
  const exact = found.filter(
    (a) => a.code.toLowerCase() === wanted || (a.country === country && fold(a.town) === wanted),
  );
  return joined([exact, airportsOf(country), found], (a) => a.code, most);
}

/** The same with towns. */
export function offeredTowns(typed: string, most: number): Town[] {
  const country = countryNamed(fold(typed));
  const key = (t: Town) => `${t.country}:${t.town}`;
  const found = joined([townsFrom(fold(typed), most), findTowns(typed, most)], key, most);
  if (country === null) return found;
  const exact = found.filter((t) => t.country === country);
  return joined([exact, largestTowns(country, most), found], key, most);
}
