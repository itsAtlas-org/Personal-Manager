// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which airport or town some words of a calendar or a mail mean: "London LHR", "Heathrow Terminal 5", "Rome with Anna",
// "1 Mill Lane, Leeds LS1 4AB, United Kingdom". What isn't sure stays words, for the person to say.

import { airport, airportsNamed, endOf, fold } from "../places/airports";
import { townsNamed } from "../places/towns";
import type { Typed } from "../places/typed";
import { countries, isCountry } from "../places/world";
import type { End } from "../trips/types";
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

/** An airport, for a flight. Of a town with several large ones, the one that `known` has; or else only the town,
 *  since the words don't say more. */
export function airportOf(text: string, known: ReadonlySet<string>): Typed {
  const codes = codesIn(text);
  const said = airport(codes[codes.length - 1] ?? null);
  if (said !== null) return typed(text, endOf(said));
  const words = cleaned(text.split(/[,(/|·]/u)[0]);
  for (const run of runs(words)) {
    const found = airportsNamed(run);
    if (found.length === 0) continue;
    const chosen = found.filter((a) => known.has(a.code));
    const [first, second] = chosen.length === 1 ? chosen : found;
    const { town, country, size } = first;
    if (second === undefined || size > second.size) return typed(text, endOf(first));
    // Several of one town; or of several towns, where nothing says which is meant.
    return found.every((a) => a.size < size || (a.town === town && a.country === country))
      ? typed(text, { airport: null, town, country })
      : typed(text, null);
  }
  return typed(text, null);
}

/** The same for one that a mail names, mostly by its letters. */
export function airportAt({ name, code }: Stop, known: ReadonlySet<string>): Typed {
  const said = airport(code);
  return said === null ? airportOf(name, known) : typed(name === "" ? code : name, endOf(said));
}

/** What a country is called beside its name in the person's region. */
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
  brasil: "BR",
  osterreich: "AT",
  schweiz: "CH",
  suisse: "CH",
};

const countryIn = (text: string): string | null => {
  const words = fold(text);
  return ALSO[words] ?? countries().find((c) => fold(c.name) === words)?.code ?? null;
};

/** The town of an address, or of a station's name. `likely` are countries the person was in on those days. */
export function townOf(text: string, likely: readonly string[]): Typed {
  let parts = text
    .split(/[,\n(]/u)
    .map((p) => p.trim())
    .filter((p) => p !== "");
  const country = parts.length > 1 ? countryIn(parts[parts.length - 1]) : null;
  if (country !== null) parts = parts.slice(0, -1);
  // The first part of an address is its street or its house: "York Road" isn't in York.
  const [first, ...rest] = parts;
  const look = parts.length > 1 ? [...rest.reverse(), ...(/\d/.test(first) ? [] : [first])] : parts;
  for (const part of look) {
    // A postcode has a number in it, and stands beside the town.
    const words = cleaned(part.replace(/\S*\d\S*/gu, " "));
    for (const run of runs(words)) {
      const found = townsNamed(run);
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
  const code = isCountry(letters) ? letters : countryIn(country);
  if (code === null) return townOf(town, likely);
  const there = townsNamed(fold(town)).find((t) => t.country === code);
  const name = there?.town ?? town.trim();
  return typed(town, name === "" ? null : { airport: null, town: name, country: code }, code);
}
