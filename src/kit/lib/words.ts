// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's texts in the language the person chose. The English text stays where it is used and is also the
// key: `say("Save changes")` finds the other languages' words in `src/locales/<language>/`, and gives the
// English back where there are none. So a screen reads as it always did, and a text that isn't translated
// yet is English, never a code or a gap. `just words` fails on one, and on text no call here goes round.
//
// The language is set once, before any other module of a window is loaded (`src/boot.ts`; a mod's page
// does the same), and changing it loads the window again. That is why these are plain functions and not
// hooks, and why a constant at the top of a module may hold a translated text.
//
//   say("Copied {name}", { name })                   a value in a text
//   sayCount(n, "{n} file", "{n} files")             one and more; each language has its own forms
//   sayWith("Read <b>this</b> first", { b: (c) => <strong>{c}</strong> })      elements in a text
//   sayAs("a verb", "Open")                          one English word where another language needs two
//   sayList(names)                                   "a, b and c"
//
// A sentence is one text, never pieces put together: other languages have another order.

import { createElement, Fragment, type ReactNode } from "react";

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

type Value = string | number | boolean | null | undefined;
type Values = Readonly<Record<string, Value>>;
type Parts = Readonly<Record<string, ReactNode | ((inside: ReactNode) => ReactNode)>>;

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
  return text.replace(HOLE, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return whole;
    const value = values[name];
    return value == null || typeof value === "boolean" ? "" : String(value);
  });
}

const find = (key: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(catalogue, key) ? catalogue[key] : undefined;

/** `text` in PM's language, each `{name}` in it with the value of that name. */
export const say = (text: string, values?: Values): string => fill(find(text) ?? text, values);

/** {@link say}, for an English word that another language has two words for. `context` says which, to the
 *  person who translates it, and is never shown. */
export const sayAs = (context: string, text: string, values?: Values): string =>
  fill(find(`${context}::${text}`) ?? text, values);

function plural(n: number, one: string, other: string): string {
  const found = find(`${one}|${other}`);
  if (found === undefined) return n === 1 ? one : other;
  const forms = found.split("|");
  const at = pluralForms(language).indexOf(new Intl.PluralRules(language).select(n));
  return forms[at] ?? forms[forms.length - 1];
}

/** `one` or `other`, by `n`, which is `{n}` in the text unless `values` has its own. */
export const sayCount = (n: number, one: string, other: string, values?: Values): string =>
  fill(plural(n, one, other), { n, ...values });

const TAG = /<(\w+)\/>|<(\w+)>([\s\S]*?)<\/\2>|\{(\w+)\}/g;

function build(text: string, parts: Parts): ReactNode[] {
  const out: ReactNode[] = [];
  let from = 0;
  for (const found of text.matchAll(TAG)) {
    const [whole, alone, around, inside, hole] = found;
    const part = parts[alone ?? around ?? hole];
    if (part === undefined) continue;
    if (found.index > from) out.push(text.slice(from, found.index));
    from = found.index + whole.length;
    if (typeof part === "function") {
      out.push(part(inside === undefined ? null : together(build(inside, parts))));
    } else {
      out.push(part);
    }
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

const together = (nodes: ReactNode[]): ReactNode =>
  nodes.length === 1 ? nodes[0] : createElement(Fragment, null, ...nodes);

/** {@link say} for a text with elements in it: `<b>…</b>` is what `parts.b` makes of the words between, and
 *  `<icon/>` or `{name}` is `parts.icon` or `parts.name`. The other languages may put them elsewhere. */
export const sayWith = (text: string, parts: Parts): ReactNode =>
  together(build(find(text) ?? text, parts));

/** {@link sayWith}, with {@link sayCount}'s two forms. */
export const sayCountWith = (n: number, one: string, other: string, parts: Parts = {}): ReactNode =>
  together(build(plural(n, one, other), { n, ...parts }));

/** Names or things one after the other, as a sentence has them: "a, b and c". */
export const sayList = (things: readonly string[]): string =>
  new Intl.ListFormat(language === "en" ? "en-GB" : language, { type: "conjunction" }).format(
    things,
  );
