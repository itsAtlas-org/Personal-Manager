// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What kind of trip it was: one of these, or the person's own word.

import { fold } from "../places/airports";
import { say } from "../../../../src/kit/lib/words";

const KINDS: Readonly<Record<string, string>> = {
  city: say("City trip"),
  beach: say("Beach"),
  nature: say("Nature"),
  hiking: say("Hiking"),
  road: say("Road trip"),
  cruise: say("Cruise"),
  ski: say("Skiing"),
  festival: say("Festival or event"),
  family: say("Family and friends"),
  work: say("Work"),
  conference: say("Conference"),
};

/** The ones to choose from. */
export const kinds: readonly string[] = Object.keys(KINDS);

/** Whether a kind is one of those, and not the person's own word. */
export const isListed = (kind: string): boolean => kinds.includes(kind);

export const kindText = (kind: string): string => (isListed(kind) ? KINDS[kind] : kind);

/** The listed one that is meant by a word, or else the word. */
export function kindFrom(word: string): string {
  const typed = fold(word);
  return kinds.find((kind) => kind === typed || fold(KINDS[kind]) === typed) ?? word;
}
