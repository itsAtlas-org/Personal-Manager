// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The two sides of a card out of its kind's templates. Only what changes the words is followed: a field, one that is
// shown when another is filled in or empty, and the sides of a gap. The rest of what a template can do is looks.
// https://docs.ankiweb.net/templates/fields.html

import { plainOf } from "./html";

/** What a card knows beside its fields. */
export interface Context {
  fields: ReadonlyMap<string, string>;
  /** The gap that is asked, or null for a card that has none. */
  cloze: number | null;
}

const CLOZE = /\{\{c(\d+(?:,\d+)*)::((?:(?!\{\{c\d)[\s\S])*?)\}\}/;

/** One gap of a field, without others in it. */
export interface Cloze {
  numbers: number[];
  words: string;
  hint: string;
}

/** Put something else in the place of every gap, the inner ones first. */
export function eachCloze(text: string, put: (cloze: Cloze) => string): string {
  let left = text;
  // Each round takes one gap away, so this ends.
  for (let found = CLOZE.exec(left); found !== null; found = CLOZE.exec(left)) {
    const [all, n, inside] = found;
    const [words, ...hint] = inside.split("::");
    const said = put({ numbers: n.split(",").map(Number), words, hint: hint.join("::") });
    left = left.slice(0, found.index) + said + left.slice(found.index + all.length);
  }
  return left;
}

export const clozeNumbers = (text: string): number[] => {
  const numbers = new Set<number>();
  eachCloze(text, (cloze) => {
    for (const n of cloze.numbers) numbers.add(n);
    return cloze.words;
  });
  return [...numbers];
};

const clozed = (text: string, n: number | null, isAnswer: boolean): string =>
  eachCloze(text, ({ numbers, words, hint }) =>
    isAnswer || n === null || !numbers.includes(n) ? words : hint === "" ? "[…]" : `[${hint}]`,
  );

/** The words that are hidden under that number. */
const onlyCloze = (text: string, n: number): string => {
  const found: string[] = [];
  eachCloze(text, ({ numbers, words }) => {
    if (numbers.includes(n)) found.push(words);
    return words;
  });
  return found.join(", ");
};

const isEmpty = (html: string): boolean => {
  const { text, pictures, hasSound } = plainOf(html);
  return text === "" && pictures.length === 0 && !hasSound;
};

/** A template without its remarks. */
function withoutRemarks(template: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const start = template.indexOf("<!--", from);
    const end = start < 0 ? -1 : template.indexOf("-->", start + 4);
    if (end < 0) return out + template.slice(from);
    out += template.slice(from, start);
    from = end + 3;
  }
}

const TAG = /\{\{([#^/]?)([^{}]*)\}\}/g;

/** One side of a card, still as HTML. What the other side says is left out of an answer: it is shown already. */
export function render(written: string, { fields, cloze }: Context, isAnswer: boolean): string {
  const template = withoutRemarks(written);
  let out = "";
  let from = 0;
  // Which parts are open, and whether what stands in them shows.
  const open: { name: string; isOn: boolean }[] = [];
  const isShown = () => open.every(({ isOn }) => isOn);
  const add = (text: string) => {
    if (isShown()) out += text;
  };
  for (const found of template.matchAll(TAG)) {
    const [all, sign, inside] = found;
    const source = found.input;
    add(source.slice(from, found.index));
    from = found.index + all.length;
    const name = inside.trim();
    if (sign === "#" || sign === "^") {
      // `{{#c2}}` is there for the card of that gap.
      const gap = /^c(\d+)$/.exec(name);
      const isFull = fields.has(name)
        ? !isEmpty(fields.get(name) ?? "")
        : gap !== null && Number(gap[1]) === cloze;
      open.push({ name, isOn: isFull === (sign === "#") });
      continue;
    }
    if (sign === "/") {
      const at = open.map((one) => one.name).lastIndexOf(name);
      if (at >= 0) open.splice(at);
      continue;
    }
    const filters = name.split(":");
    const field = (filters.pop() ?? "").trim();
    const kinds = filters.map((filter) => filter.trim());
    if (field === "FrontSide" || kinds.some((kind) => kind.startsWith("tts"))) continue;
    const text = fields.get(field) ?? "";
    // Typing the answer: there is nothing to see on the question's side.
    if (kinds.includes("type") && !isAnswer) continue;
    if (kinds.includes("cloze-only")) add(cloze === null ? "" : onlyCloze(text, cloze));
    else if (kinds.includes("cloze")) add(clozed(text, cloze, isAnswer));
    else add(text);
  }
  add(template.slice(from));
  return out;
}

/** The fields an answer shows beside the one with the gaps: a remark, a source, an example. */
export const fieldsIn = (template: string): string[] =>
  Array.from(template.matchAll(TAG))
    .filter(([, sign]) => sign === "")
    .map(([, , inside]) => (inside.split(":").pop() ?? "").trim());
