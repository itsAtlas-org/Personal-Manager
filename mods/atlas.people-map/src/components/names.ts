// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What people are called, and what a relation reads like.

import { say, sayCommas } from "../../../../src/kit/lib/words";
import type { Dot, Tie } from "../people/graph";

export const nameOf = (dot: Dot | undefined): string =>
  dot === undefined ? "" : dot.kind === "you" ? say("You") : dot.name;

/** What the other one is: "Sister", or "Sister of" where only the other's record says so. Empty when no word
 *  was given. */
export function wordsOf({ words, wordsOf }: Tie): string {
  if (words.length > 0) return sayCommas(words);
  if (wordsOf.length > 0) return say("{relation} of", { relation: sayCommas(wordsOf) });
  return "";
}

/** The same with their name: "Sister: Bea", "Sister of Bea", or the name alone. */
export function sentenceOf(tie: Tie): string {
  const name = nameOf(tie.other);
  if (tie.words.length > 0)
    return say("{relation}: {name}", { relation: sayCommas(tie.words), name });
  if (tie.wordsOf.length > 0)
    return say("{relation} of {name}", { relation: sayCommas(tie.wordsOf), name });
  return name;
}
