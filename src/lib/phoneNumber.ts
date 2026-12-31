// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Phone numbers in the person editor: the country shown beside a number, formatting as you type, and
// the international form a number is saved in. The editor loads this, and the record only to lay out
// a WhatsApp number read from its link (the record and the list show a phone's stored text), so the
// library is fetched with a dynamic import and the main bundle doesn't grow by it. `min` metadata:
// it checks lengths, not whole number plans, which suits an app that never refuses a number.
//
// The rule that matters most: PM never blocks and never guesses. Short codes ("999"), service
// numbers ("*123"), anything with letters and anything the library can't read keep exactly the text
// that was typed; a number with no country shown is saved as typed too.

import type { CountryCode } from "libphonenumber-js/min";
import { ZONE_COUNTRY } from "./zoneCountry";
import { appLanguage, say } from "../kit/lib/words";

export type PhoneLib = typeof import("libphonenumber-js/min");

let loading: Promise<PhoneLib> | null = null;
/** The library, fetched on first use and kept. A failed fetch isn't kept, so the next ask retries. */
export function loadPhoneLib(): Promise<PhoneLib> {
  loading ??= import("libphonenumber-js/min").catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}

/** The country of PM's time zone, as an ISO 3166-1 code, or null when the zone is unknown. */
export function zoneCountry(zone: string | null | undefined): string | null {
  return (zone && ZONE_COUNTRY[zone]) || null;
}

/** Where a calling code shared by several countries points when the digits can't tell yet: the
 *  country nearly everyone means. Any other shared code falls back to the first country listed. */
const MAIN_COUNTRY: Readonly<Record<string, string>> = {
  "1": "US",
  "7": "RU",
  "39": "IT",
  "44": "GB",
  "47": "NO",
  "61": "AU",
  "212": "MA",
  "262": "RE",
  "290": "SH",
  "358": "FI",
  "590": "GP",
  "599": "CW",
};

/** The calling code of a country ("44" for GB), or null for a code the library doesn't know. */
export function callingCode(lib: PhoneLib, iso: string): string | null {
  try {
    return lib.getCountryCallingCode(iso as CountryCode);
  } catch {
    return null;
  }
}

const readsInternational = (text: string) => text.trimStart().startsWith("+");
const digitsOf = (text: string) => text.replace(/\D/g, "");

/** A number's text split from its tail: the extension ("ext. 12", "x12", "#12", or a marker still
 *  waiting for its digits) and the spaces after it. The library drops a typed extension, so it is
 *  taken off before the number is formatted and put back after. */
function splitTail(text: string): { main: string; tail: string; ext: string } {
  const m = /^(.*?)(\s*(?:(?:ext\.?|extension|x|#)\s*(\d*))?\s*)$/i.exec(text);
  const main = m?.[1] ?? text;
  // An "x" or "#" with nothing before it is a service code, not an extension.
  if (!/\d/.test(main)) return { main: text, tail: "", ext: "" };
  return { main, tail: m?.[2] ?? "", ext: m?.[3] ?? "" };
}

/** Characters a number is written with: anything else (letters, "*") means it isn't a plain number
 *  and is left as typed. */
const PLAIN_NUMBER = /^[\d\s+().-]*$/;

/** What a "+" number says about its country: the library's reading when the digits settle it, else
 *  the country already shown if it has that calling code, else the main country of the code. */
function countryOfInternational(
  lib: PhoneLib,
  text: string,
  current: string | null,
): string | null {
  const reader = new lib.AsYouType();
  reader.input(text);
  const found = reader.getCountry();
  if (found) return found;
  const code = reader.getCallingCode();
  if (!code) return null;
  if (current && callingCode(lib, current) === code) return current;
  const main = MAIN_COUNTRY[code];
  if (main && callingCode(lib, main) === code) return main;
  return lib.getCountries().find((c) => callingCode(lib, c) === code) ?? null;
}

/** The country to show for a number: the one its "+" names, else the one picked. */
export function shownCountry(lib: PhoneLib, text: string, picked: string | null): string | null {
  if (!readsInternational(text)) return picked;
  const named = countryOfInternational(lib, splitTail(text).main, picked);
  // A pick between countries that share the number's calling code (+44: Jersey, the Isle of Man) is
  // the person's own call, and the digits alone don't settle it.
  if (picked && named && callingCode(lib, picked) === callingCode(lib, named)) return picked;
  return named ?? picked;
}

export interface Typed {
  /** The text for the box. */
  value: string;
  /** The country the row carries after this change. */
  country: string | null;
}

/** One change to a number's box. With `format`, the number is laid out the way that country writes
 *  it as it is typed; without (a deletion, an edit in the middle) the text stays as it is, so a
 *  backspace over a space isn't put straight back. A "+" in front switches the country to the one the
 *  number names; with no country and no "+", nothing is assumed and nothing is changed. */
export function typePhone(
  lib: PhoneLib,
  text: string,
  country: string | null,
  format: boolean,
): Typed {
  const { main, tail } = splitTail(text);
  if (!/\d/.test(main) || !PLAIN_NUMBER.test(main)) return { value: text, country };
  if (readsInternational(main)) {
    // "+3" names no country yet: the one the row had stays, so deleting the "+" gives it back.
    const named = countryOfInternational(lib, main, country) ?? country;
    return { value: format ? laidOut(lib, main, undefined, tail) : text, country: named };
  }
  if (!country || !format) return { value: text, country };
  return { value: laidOut(lib, main, country, tail), country };
}

/** `main` as the library lays it out, with its tail back; the text as typed when the layout would
 *  lose or add a digit (it never should: a changed number is worse than an unformatted one). */
function laidOut(lib: PhoneLib, main: string, country: string | undefined, tail: string): string {
  const out = new lib.AsYouType(country as CountryCode | undefined).input(main);
  return digitsOf(out) === digitsOf(main) ? out + tail : main + tail;
}

/** The text a number is saved as. With a country shown (or a "+" in the text) a number the library
 *  can read becomes its international form: "020 7946 0000" with GB is "+44 20 7946 0000", and an
 *  extension stays as " ext. 12". Everything else comes back as it was. */
export function savedPhone(lib: PhoneLib, text: string, country: string | null): string {
  const { main, ext } = splitTail(text);
  const body = main.trim();
  if (!/\d/.test(body) || !PLAIN_NUMBER.test(body)) return text;
  if (!readsInternational(body) && !country) return text;
  const parsed = lib.parsePhoneNumberFromString(
    body,
    (country ?? undefined) as CountryCode | undefined,
  );
  // A number whose length no plan of its country allows ("999", "112") is a short code.
  if (!parsed?.isPossible()) return text;
  // A leading zero left in a number the library can't vouch for would be the trunk zero, wrongly kept.
  if (!parsed.isValid() && parsed.nationalNumber.startsWith("0")) return text;
  const international = parsed.formatInternational();
  return ext ? say("{international} ext. {ext}", { international, ext }) : international;
}

export interface CountryOption {
  iso: string;
  name: string;
  /** The calling code without its "+". */
  code: string;
  /** Lowercase text the filter looks in: name, ISO code and calling code. */
  search: string;
}

let options: CountryOption[] | null = null;
/** Every country the library knows, by name. Listed by country, never by code, because +1 and +7 are
 *  shared. Names follow Intl.DisplayNames, as the time zone list does, and the English ones find a country too. */
export function countryOptions(lib: PhoneLib): CountryOption[] {
  if (options) return options;
  let names: Intl.DisplayNames | null = null;
  let english: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([appLanguage()], { type: "region" });
    if (appLanguage() !== "en") english = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    names = null;
  }
  options = lib
    .getCountries()
    .flatMap((iso) => {
      const code = callingCode(lib, iso);
      if (!code) return [];
      const named = names?.of(iso);
      const name = named && named !== iso ? named : iso;
      const search = [name, ...(english ? [english.of(iso)] : []), iso, `+${code}`].join(" ");
      return [{ iso, name, code, search: search.toLowerCase() }];
    })
    .sort((a, b) => a.name.localeCompare(b.name, appLanguage()));
  return options;
}

/** The options a query narrows to: every word of it must be somewhere in an option's text. */
export function filterCountries(all: readonly CountryOption[], query: string): CountryOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...all];
  return all.filter((o) => words.every((w) => o.search.includes(w)));
}
