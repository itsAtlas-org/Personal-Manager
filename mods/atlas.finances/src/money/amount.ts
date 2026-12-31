// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Money: amounts in a currency's smallest unit, read from what a person types and written the way
// their region does (PM's "Region format").

import { namesLocale, perRegion } from "../../../../src/kit/lib/region";

/** The currencies offered first, the most used of them at the top. Any other is under them. */
const COMMON = [
  "GBP",
  "EUR",
  "USD",
  "INR",
  "AED",
  "AUD",
  "BRL",
  "CAD",
  "CHF",
  "CNY",
  "CZK",
  "DKK",
  "HKD",
  "HUF",
  "JPY",
  "KRW",
  "MXN",
  "NOK",
  "NZD",
  "PLN",
  "SEK",
  "SGD",
  "TRY",
  "ZAR",
] as const;

/** The currency a computer's region pays in, for the first one a person adds. */
const OF_REGION: Readonly<Record<string, string>> = {
  AE: "AED",
  AU: "AUD",
  BR: "BRL",
  CA: "CAD",
  CH: "CHF",
  CN: "CNY",
  CZ: "CZK",
  DK: "DKK",
  GB: "GBP",
  HK: "HKD",
  HU: "HUF",
  IN: "INR",
  JP: "JPY",
  KR: "KRW",
  MX: "MXN",
  NO: "NOK",
  NZ: "NZD",
  PL: "PLN",
  SE: "SEK",
  SG: "SGD",
  TR: "TRY",
  US: "USD",
  ZA: "ZAR",
};

/** The most an amount may be, in its smallest unit: sums of thousands of them stay exact. */
export const AMOUNT_MOST = 1e12;

const formats = perRegion((locale) => ({ locale, of: new Map<string, Intl.NumberFormat>() }));

function formatOf(currency: string): Intl.NumberFormat {
  const { locale, of } = formats();
  let format = of.get(currency);
  if (!format) {
    format = new Intl.NumberFormat(locale, { style: "currency", currency });
    of.set(currency, format);
  }
  return format;
}

/** Three capital letters: what `Intl` takes, whether or not it knows the currency. */
export const isCurrency = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Z]{3}$/.test(value);

/** How many digits follow the point: 2 for pounds, none for yen. */
export const decimalsOf = (currency: string): number =>
  formatOf(currency).resolvedOptions().maximumFractionDigits ?? 2;

/** An amount as money, in the way of writing it in use. */
export const moneyText = (amount: number, currency: string): string =>
  formatOf(currency).format(amount / 10 ** decimalsOf(currency));

/** An amount as a person would type it ("9.99"), for a field to start with. */
export const amountText = (amount: number, currency: string): string =>
  (amount / 10 ** decimalsOf(currency)).toFixed(decimalsOf(currency));

/** The amount somebody typed, or null when it is no amount. A point or a comma may be the decimal one:
 *  the last of them is, unless exactly three digits follow it where the currency has no three
 *  decimals, and then it parts the thousands. */
export function readAmount(text: string, currency: string): number | null {
  const plain = text.replace(/[\s'’\u00a0\u202f]/g, "");
  if (!/^\d[\d.,]*$/.test(plain) || plain.length > 20) return null;
  const decimals = decimalsOf(currency);
  const at = Math.max(plain.lastIndexOf("."), plain.lastIndexOf(","));
  const after = at === -1 ? "" : plain.slice(at + 1);
  const parts = at === -1 || after.length > decimals ? [plain, ""] : [plain.slice(0, at), after];
  const [whole, fraction] = parts;
  // One mark can't both part the thousands and begin the decimals.
  if (at !== -1 && whole !== plain && whole.includes(plain[at])) return null;
  if (!/^\d+$/.test(whole) && !/^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(whole)) return null;
  const amount = Number(whole.replace(/[.,]/g, "") + fraction.padEnd(decimals, "0"));
  return amount <= AMOUNT_MOST ? amount : null;
}

const names = perRegion(() => {
  try {
    return new Intl.DisplayNames(namesLocale(), { type: "currency" });
  } catch {
    return null;
  }
});

/** "GBP, British Pound". */
export function currencyText(currency: string): string {
  const name = names()?.of(currency);
  return name && name !== currency ? `${currency}, ${name}` : currency;
}

/** The currencies to choose from: the common ones, and every other one the computer knows. `kept` is
 *  always among them. */
export function currencies(kept: string): { common: string[]; others: string[] } {
  // Newer than the TypeScript library the mods are checked against, and than some older web engines.
  const { supportedValuesOf } = Intl as { supportedValuesOf?: (key: "currency") => string[] };
  const known = supportedValuesOf?.("currency") ?? [];
  const common: string[] = [...COMMON];
  const others = [...new Set([...known, kept])].filter((c) => !common.includes(c)).sort();
  return { common, others };
}

/** The currency to start with where nothing says better. */
export function homeCurrency(languages: readonly string[]): string {
  for (const language of languages) {
    try {
      const region = new Intl.Locale(language).region;
      if (region && OF_REGION[region]) return OF_REGION[region];
    } catch {
      /* no language tag: the next one may be */
    }
  }
  return "EUR";
}
