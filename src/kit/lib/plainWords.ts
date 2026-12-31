// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The part of words.ts that needs no React, for what has none: the Map, and a worker. Everything else imports
// `./words`, which says how all of it is used.

export const APP_LANGUAGES = ["en", "de", "hi", "zh-Hans"] as const;
export type AppLanguage = (typeof APP_LANGUAGES)[number];

/** Each language by its own name, which is how a person looks for theirs. Never translated. */
export const LANGUAGE_NAMES: Record<AppLanguage, string> = {
  en: "English",
  de: "Deutsch",
  hi: "हिन्दी",
  "zh-Hans": "简体中文",
};

export const isAppLanguage = (value: unknown): value is AppLanguage =>
  (APP_LANGUAGES as readonly unknown[]).includes(value);

/** English to the other language. A plural's forms stand in one text with `|` between them, in the order of
 *  {@link pluralForms}, and so does its key. */
export type Catalogue = Readonly<Record<string, string>>;

export type Value = string | number | boolean | null | undefined;
export type Values = Readonly<Record<string, Value>>;

let language: AppLanguage = "en";
let catalogue: Catalogue = {};

/** Only a window's first lines call this, before anything that holds a text is loaded; and tests. */
export function setWords(next: AppLanguage, words: Catalogue): void {
  language = next;
  catalogue = words;
}

/** The language PM is shown in. */
export const appLanguage = (): AppLanguage => language;

/** The plural forms a language's texts have, in the order they are written in. */
export function pluralForms(of: AppLanguage): Intl.LDMLPluralRule[] {
  return of === "zh-Hans" ? ["other"] : ["one", "other"];
}

const HOLE = /\{(\w+)\}/g;

function fill(text: string, values?: Values): string {
  if (!values) return text;
  return text.replace(HOLE, (whole, name: string, at: number) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return whole;
    const value = values[name];
    if (value == null || typeof value === "boolean") return "";
    return spaced(text.slice(0, at), String(value), text.slice(at + whole.length));
  });
}

const HAN_END = /\p{Script=Han}$/u;
const HAN_START = /^\p{Script=Han}/u;
const LATIN_END = /[A-Za-z0-9]$/;
const LATIN_START = /^[A-Za-z0-9]/;

/** `value` as it stands between two pieces of a text. Chinese has a space between its own characters and a
 *  Latin word or a number, and a translator can't know which of the two a name will be. */
export function spaced(before: string, value: string, after: string): string {
  if (language !== "zh-Hans") return value;
  const gap = (left: string, right: string): string =>
    (HAN_END.test(left) && LATIN_START.test(right)) ||
    (LATIN_END.test(left) && HAN_START.test(right))
      ? " "
      : "";
  return gap(before, value) + value + gap(value, after);
}

/** The other language's words for a key, if it has any. */
export const find = (key: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(catalogue, key) ? catalogue[key] : undefined;

/** `text` in PM's language, each `{name}` in it with the value of that name. */
export const say = (text: string, values?: Values): string => fill(find(text) ?? text, values);

/** {@link say}, for an English word that another language has two words for. `context` says which, to the
 *  person who translates it, and is never shown. */
export const sayAs = (context: string, text: string, values?: Values): string =>
  fill(find(`${context}::${text}`) ?? text, values);

/** {@link say} for words a search looks in and nobody sees: PM's language's and the English ones. */
export const sayToFind = (text: string): string => {
  const found = find(text);
  return found === undefined || found === text ? text : `${found} ${text}`;
};

/** Somebody's own words or a name in quotes, as the language writes them. */
export const sayQuoted = (text: string): string => say("“{text}”", { text });

/** The form of a counted text that `n` takes, with its holes. */
export function plural(n: number, one: string, other: string): string {
  const found = find(`${one}|${other}`);
  if (found === undefined) return n === 1 ? one : other;
  const forms = found.split("|");
  const at = pluralForms(language).indexOf(new Intl.PluralRules(language).select(n));
  return forms[at] ?? forms[forms.length - 1];
}

/** `one` or `other`, by `n`, which is `{n}` in the text unless `values` has its own. */
export const sayCount = (n: number, one: string, other: string, values?: Values): string =>
  fill(plural(n, one, other), { n, ...values });

const listed = (things: readonly string[], type: "conjunction" | "disjunction"): string =>
  new Intl.ListFormat(language === "en" ? "en-GB" : language, { type })
    .formatToParts(things)
    .map(({ type: kind, value }, at, all) =>
      kind === "literal"
        ? spaced(all[at - 1]?.value ?? "", value, all[at + 1]?.value ?? "")
        : value,
    )
    .join("");

/** Names or things one after the other, as a sentence has them: "a, b and c". */
export const sayList = (things: readonly string[]): string => listed(things, "conjunction");

/** Things one after the other with only a comma between them, which Chinese writes "、" in a list. */
export const sayCommas = (things: readonly unknown[]): string =>
  things.join(language === "zh-Hans" ? "、" : ", ");

/** {@link sayList} for a choice: "a, b or c". */
export const sayEither = (things: readonly string[]): string => listed(things, "disjunction");
