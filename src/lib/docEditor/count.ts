// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How many words and characters a document has, as Word and Google Docs count them: a word is what stands
// between spaces and has a letter or a number in it, and each Chinese or Japanese character is one.

import type { Node as PMNode } from "prosemirror-model";
import { formatNumber } from "../format";
import { sayCount } from "../../kit/lib/words";

export interface Count {
  words: number;
  characters: number;
}

const ALONE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

export function countText(text: string): Count {
  let alone = 0;
  const rest = text.replace(ALONE, () => (alone++, " "));
  const words = rest.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { words: alone + words, characters: [...text.replace(/\n/g, "")].length };
}

export const countPage = (doc: PMNode, from = 0, to = doc.content.size): Count =>
  countText(doc.textBetween(from, to, "\n", "\n"));

/** In the Markdown neither a tag is a word nor what a list's line starts with (`1.`, `- [x]`). */
export const countMarkdown = (text: string): Count =>
  countText(
    text
      .split(/<\/?[a-z][^<>]*>/i)
      .join("")
      .replace(/^([ \t>]*)(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ x]\][ \t])?/gim, "$1"),
  );

export const sayWords = (n: number): string =>
  sayCount(n, "{n} word", "{n} words", { n: formatNumber(n) });
export const sayCharacters = (n: number): string =>
  sayCount(n, "{n} character", "{n} characters", { n: formatNumber(n) });
