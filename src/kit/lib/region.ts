// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which region's way of writing is in use: the clock, numbers, money, and the names of months and weekdays.
// One place for a page. `format.ts` writes with it, and nothing else asks the web engine for a format of its
// own (ESLint says so). PM's page sets it from Settings (`lib/regionFormat.ts`), a mod's from what PM sends
// (`mods/region.ts`).
//
// Not in it: dates in numbers, which are day, month, year for everyone, and the words themselves: English ones
// are British for everyone. The names of months, weekdays and countries are in PM's language, whatever the
// region (`namesLocale`).

import { useSyncExternalStore } from "react";

import { appLanguage, type AppLanguage } from "./plainWords";

/** What PM writes when nothing says otherwise. */
export const BRITISH = "en-GB";
export const AMERICAN = "en-US";

let locale: string | undefined;
const listeners = new Set<() => void>();

/** A language tag the web engine has formats for, as it spells it, or null. */
export function knownLocale(tag: unknown): string | null {
  if (typeof tag !== "string" || tag === "") return null;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(tag)[0] ?? null;
  } catch {
    return null;
  }
}

/** The locale to write with. Undefined, so the web engine's own, until the page has been told one. */
export const regionLocale = (): string | undefined => locale;

/** Write with `tag` from now on, or with the web engine's own for one it doesn't know. */
export function setRegionLocale(tag: string | null | undefined): void {
  const next = knownLocale(tag) ?? undefined;
  if (next === locale) return;
  locale = next;
  for (const tell of [...listeners]) tell();
}

export function onRegionLocale(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** {@link regionLocale} for a component, drawn again when it changes. The top of each page asks, which draws
 *  what is under it again; a component of its own (`memo`), or one that keeps written text, asks as well. */
export const useRegionLocale = (): string | undefined =>
  useSyncExternalStore(onRegionLocale, regionLocale, regionLocale);

/** The locale for the names of months, weekdays, countries and currencies: PM's language, as the region in use
 *  has it where it speaks that (American English, Austria's "Jänner"). PM's own English is British. */
export function namesLocale(): string | undefined {
  const language = appLanguage();
  if (locale?.split("-")[0] === language || (language === "en" && locale === undefined))
    return locale;
  return language === "en" ? BRITISH : language;
}

/** What `make` gives for the region in use, made once for as long as that and PM's language stay the same. */
export function perRegion<T>(make: (locale: string | undefined) => T): () => T {
  let made: { of: string | undefined; in: AppLanguage; it: T } | null = null;
  return () => {
    const language = appLanguage();
    if (made === null || made.of !== locale || made.in !== language)
      made = { of: locale, in: language, it: make(locale) };
    return made.it;
  };
}
