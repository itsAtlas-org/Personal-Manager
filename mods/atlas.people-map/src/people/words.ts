// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words PM offers for what somebody is to you. PM stores them in small English letters, so they are said
// here as PM's People tab says them (src/lib/relations.ts, which no mod can import:
// scripts/relation-words.test.mjs holds the two together). Any other word is somebody's own.

import { say } from "../../../../src/kit/lib/words";

const SHOWN = new Map(
  Object.entries({
    partner: say("Partner"),
    mum: say("Mum"),
    dad: say("Dad"),
    parent: say("Parent"),
    brother: say("Brother"),
    sister: say("Sister"),
    sibling: say("Sibling"),
    son: say("Son"),
    daughter: say("Daughter"),
    child: say("Child"),
    grandma: say("Grandma"),
    grandad: say("Grandad"),
    grandparent: say("Grandparent"),
    aunt: say("Aunt"),
    uncle: say("Uncle"),
    cousin: say("Cousin"),
    niece: say("Niece"),
    nephew: say("Nephew"),
    "in-law": say("In-law"),
    "extended family": say("Extended family"),
    friend: say("Friend"),
    "close friend": say("Close friend"),
    flatmate: say("Flatmate"),
    classmate: say("Classmate"),
    colleague: say("Colleague"),
    neighbour: say("Neighbour"),
  }),
);

/** What somebody is to you, as PM says it. */
export const toYouWord = (stored: string): string => SHOWN.get(stored) ?? stored;

/** A word typed on a record, with its first letter large. */
export const typedWord = (word: string): string => {
  const [first = "", ...rest] = word.trim();
  return first.toLocaleUpperCase() + rest.join("");
};
