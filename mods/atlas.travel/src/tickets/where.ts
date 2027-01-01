// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which airport or town some words of a calendar or a mail mean: "London LHR", "Heathrow Terminal 5", "Rome with Anna",
// "1 Mill Lane, Leeds LS1 4AB, United Kingdom". What isn't sure stays words, for the person to say.

import { airport, airportsNamed, endOf, fold } from "../places/airports";
import { countryNamed, onlyAirport } from "../places/countryNames";
import { townsNamed } from "../places/towns";
import type { Typed } from "../places/typed";
import { isCountry } from "../places/world";
import type { End, Place } from "../trips/types";
import type { Stop } from "./picked";

/** Words that no town has, which stand beside its name. */
const BESIDE =
  /\b(?:the|international|intl|airport|flughafen|aeroporto|aeropuerto|a[ée]roport|luchthaven|terminal|railway|station)\b|\bT\d\b/giu;
/** Shorter ones are found in too many names. */
const WORD_LEAST = 3;

/** The three letters of the airports in a text. In a text all of capitals any word can look like one. */
export function codesIn(text: string): string[] {
  const words: string[] = text.match(/\p{L}+/gu) ?? [];
  const codes = words.filter((w) => /^[A-Z]{3}$/.test(w) && airport(w) !== null);
  const shouted = !/\p{Ll}/u.test(text) && words.some((w) => w.length > 3);
  // "LONDON LHR" still ends in one.
  return shouted ? codes.filter((c) => c === words[words.length - 1]) : codes;
}

const cleaned = (text: string): string[] =>
  fold(text.replace(BESIDE, " "))
    .split(" ")
    .filter((w) => w !== "" && !/^\p{N}+$/u.test(w));

/** The words from the first on, the most of them first, and then the ones up to the last. */
function runs(words: readonly string[]): string[] {
  const starts = words.map((_, n) => words.slice(0, words.length - n));
  const ends = words.slice(1).map((_, n) => words.slice(n + 1));
  return [...starts, ...ends].map((w) => w.join(" ")).filter((w) => w.length >= WORD_LEAST);
}

const typed = (text: string, end: End | null, country = ""): Typed => ({
  text: text.trim(),
  end,
  country: end?.country ?? country,
});

/** Whether these words are a country's name, and of no town in that country. */
const isOnlyCountry = (words: string, country: string | null, towns: readonly Place[]): boolean =>
  country !== null && !towns.some((t) => t.country === country && fold(t.town) === words);

/** An airport, for a flight. Of a town with several large ones, the one that `known` has; or else only the town,
 *  since the words don't say more. A country's name is no airport's: "China" isn't China Bay in Sri Lanka. It is left
 *  open, unless the country has only one. */
export function airportOf(text: string, known: ReadonlySet<string>): Typed {
  const codes = codesIn(text);
  const said = airport(codes[codes.length - 1] ?? null);
  if (said !== null) return typed(text, endOf(said));
  const parts = text.split(/[,(/|·]/u);
  let country = parts.length > 1 ? countryNamed(fold(parts[parts.length - 1])) : null;
  for (const run of runs(cleaned(parts[0]))) {
    const all = airportsNamed(run);
    const named = countryNamed(run);
    if (isOnlyCountry(run, named, all)) {
      country ??= named;
      continue;
    }
    const found = country === null ? all : all.filter((a) => a.country === country);
    if (found.length === 0) continue;
    const chosen = found.filter((a) => known.has(a.code));
    const [first, second] = chosen.length === 1 ? chosen : found;
    const { town, size } = first;
    if (second === undefined || size > second.size) return typed(text, endOf(first));
    // Several of one town; or of several towns, where nothing says which is meant.
    return found.every((a) => a.size < size || (a.town === town && a.country === first.country))
      ? typed(text, { airport: null, town, country: first.country })
      : typed(text, null);
  }
  const only = country === null ? null : onlyAirport(country);
  return typed(text, only === null ? null : endOf(only));
}

/** The same for one that a mail names, mostly by its letters. */
export function airportAt({ name, code }: Stop, known: ReadonlySet<string>): Typed {
  const said = airport(code);
  return said === null ? airportOf(name, known) : typed(name === "" ? code : name, endOf(said));
}

/** The town of an address, or of a station's name. `likely` are countries the person was in on those days. */
export function townOf(text: string, likely: readonly string[]): Typed {
  let parts = text
    .split(/[,\n(]/u)
    .map((p) => p.trim())
    .filter((p) => p !== "");
  const country = parts.length > 1 ? countryNamed(fold(parts[parts.length - 1])) : null;
  if (country !== null) parts = parts.slice(0, -1);
  // The first part of an address is its street or its house: "York Road" isn't in York.
  const [first, ...rest] = parts;
  const look = parts.length > 1 ? [...rest.reverse(), ...(/\d/.test(first) ? [] : [first])] : parts;
  for (const part of look) {
    // A postcode has a number in it, and stands beside the town.
    const words = cleaned(part.replace(/\S*\d\S*/gu, " "));
    for (const run of runs(words)) {
      const found = townsNamed(run);
      if (country === null && isOnlyCountry(run, countryNamed(run), found)) continue;
      const there =
        country === null
          ? (found.find((t) => likely.includes(t.country)) ?? found[0])
          : found.find((t) => t.country === country);
      if (there === undefined) continue;
      return typed(part, { airport: null, town: there.town, country: there.country });
    }
  }
  return typed(look[0] ?? "", null, country ?? "");
}

/** The town that a mail names by itself, with its country's name or two letters. It is one, so it is kept
 *  also where Travel has never heard of it. */
export function townAt(town: string, country: string, likely: readonly string[]): Typed {
  const letters = country.trim().toUpperCase();
  const code = isCountry(letters) ? letters : countryNamed(fold(country));
  if (code === null) return townOf(town, likely);
  const there = townsNamed(fold(town)).find((t) => t.country === code);
  const name = there?.town ?? town.trim();
  return typed(town, name === "" ? null : { airport: null, town: name, country: code }, code);
}
