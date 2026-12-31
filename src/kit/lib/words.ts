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
//   sayToFind("theme dark")                          words a search looks in: English ones find it too
//   sayList(names)                                   "a, b and c", and sayEither(names) "a, b or c"
//   sayQuoted(name)                                  “name”, „name“ in German
//   sayCommas(names)                                 "a, b, c"
//
// A sentence is one text, never pieces put together: other languages have another order.

import { createElement, Fragment, type ReactNode } from "react";

import { find, plural, spaced } from "./plainWords";

export {
  APP_LANGUAGES,
  appLanguage,
  isAppLanguage,
  LANGUAGE_NAMES,
  pluralForms,
  say,
  sayAs,
  sayCommas,
  sayCount,
  sayEither,
  sayList,
  sayQuoted,
  sayToFind,
  setWords,
  type AppLanguage,
  type Catalogue,
} from "./plainWords";

type Parts = Readonly<Record<string, ReactNode | ((inside: ReactNode) => ReactNode)>>;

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
    } else if (typeof part === "string") {
      out.push(spaced(text.slice(0, found.index), part, text.slice(from)));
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
