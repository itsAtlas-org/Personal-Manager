// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A sentence with gaps. A word that is hidden stands between two brackets each, "Plants give off [[oxygen]]", with a
// hint behind a bar if there is one: "[[oxygen | a gas]]". Each gap is a question of its own. Two that are hidden
// together have the same number, "[[1#carbon dioxide]] and [[1#water]]", which is how Anki's cards come in.

export interface GapWord {
  n: number;
  word: string;
  hint: string;
}

/** As many questions as one sentence may have. */
export const GAPS_MOST = 40;
/** What stands where the hidden word was. */
export const BLANK = "____";

const GAP = /\[\[(?:(\d{1,3})#)?([^[\]|]+)(?:\|([^[\]|]*))?\]\]/g;

type Part = string | GapWord;

/** The sentence in its parts: words, and the gaps with their numbers. One without a number gets the next that is free. */
export function partsOf(text: string): Part[] {
  const taken = new Set(
    Array.from(text.matchAll(GAP), ([, n]) => (n === undefined ? 0 : Number(n))),
  );
  let free = 0;
  const number = (written: string | undefined): number => {
    if (written !== undefined) return Number(written);
    do free += 1;
    while (taken.has(free));
    return free;
  };
  const parts: Part[] = [];
  let from = 0;
  for (const found of text.matchAll(GAP)) {
    const [all, n, word, hint] = found;
    if (found.index > from) parts.push(text.slice(from, found.index));
    parts.push({ n: number(n), word: word.trim(), hint: (hint ?? "").trim() });
    from = found.index + all.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

const isGap = (part: Part): part is GapWord => typeof part !== "string";

/** The numbers of its questions. */
export const gapNumbers = (text: string): number[] =>
  [
    ...new Set(
      partsOf(text)
        .filter(isGap)
        .map(({ n }) => n),
    ),
  ].slice(0, GAPS_MOST);

/** What is under that number, or under both when two are hidden together. */
export const gapAnswer = (text: string, n: number): string =>
  partsOf(text)
    .filter(isGap)
    .filter((gap) => gap.n === n)
    .map(({ word }) => word)
    .join(", ");

/** The sentence with that gap open, and the others filled in. Null fills all of them. */
export const withGap = (text: string, n: number | null): string =>
  partsOf(text)
    .map((part) =>
      !isGap(part)
        ? part
        : part.n !== n
          ? part.word
          : part.hint === ""
            ? BLANK
            : `${BLANK} (${part.hint})`,
    )
    .join("");

/** The sentence with every gap open, for a name that gives nothing away. */
export const allBlank = (text: string): string =>
  partsOf(text)
    .map((part) => (isGap(part) ? BLANK : part))
    .join("");

/** Put what is chosen in the sentence behind a gap, or a sign that nothing was chosen (null). */
export function hide(text: string, from: number, to: number): string | null {
  const chosen = text.slice(from, to);
  const word = chosen.trim();
  if (word === "" || /[[\]|#\n]/.test(word)) return null;
  const start = from + chosen.indexOf(word);
  return `${text.slice(0, start)}[[${word}]]${text.slice(start + word.length)}`;
}
